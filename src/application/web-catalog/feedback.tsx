import { Alert, Button, Form, Input, Modal, Select, Space } from "antd";
import { useRef, useState } from "react";
import {
  feedbackCustomerPath, feedbackEvidenceLimit, feedbackKinds, feedbackMessageLimit,
  type FeedbackContext, type FeedbackKind
} from "../../feedback-contract.ts";

type Fields = { kind: FeedbackKind; message: string; evidence?: string };

const errors: Record<number, string> = {
  400: "请检查反馈内容和查询条件。",
  409: "这次提交与已有记录冲突。请再次提交。",
  413: "内容过长，请缩短反馈后重试。",
  422: "这条价格暂时无法定位。可返回价格详情核对。",
  429: "提交次数已达上限，请稍后重试。"
};
const retryMessage = "暂时无法确认是否收到。内容已保留，可重试提交。";

function FeedbackForm({ context, onClose }: { context: FeedbackContext; onClose?: () => void }) {
  const price = context.page === "price" || context.page === "catalog-price";
  const [state, setState] = useState<{ pending?: boolean; sent?: boolean; error?: string }>({});
  const attempt = useRef<{ body: string; id: string } | null>(null);
  const inFlight = useRef(false);

  async function submit(fields: Fields) {
    if (inFlight.current) return;
    inFlight.current = true;
    setState({ pending: true });
    try {
      const payload = { kind: fields.kind, context, message: fields.message.trim(), evidence: fields.evidence?.trim() || undefined };
      const body = JSON.stringify(payload);
      if (attempt.current?.body !== body) attempt.current = { body, id: crypto.randomUUID() };
      const response = await fetch("/api/v1/feedback", {
        method: "POST", headers: { "content-type": "application/json" },
        signal: AbortSignal.timeout(12_000),
        body: JSON.stringify({ id: attempt.current.id, ...payload })
      });
      if (response.ok && (await response.json()).received === true) {
        setState({ sent: true });
        return;
      }
      if (response.status === 409) attempt.current = null;
      setState({ error: errors[response.status] ?? retryMessage });
    } catch {
      setState({ error: retryMessage });
    } finally {
      inFlight.current = false;
    }
  }

  if (state.sent) return <Space orientation="vertical" className="catalog-feedback-success">
    <Alert showIcon type="success" title="反馈已收到" />
    {onClose ? <Button onClick={onClose}>关闭</Button> : <a href={feedbackCustomerPath(context)}>返回原页面</a>}
  </Space>;

  return <Form className="catalog-feedback-form" layout="vertical" requiredMark={false}
    initialValues={{ kind: price ? "correction" : "missing" }} onFinish={submit} disabled={state.pending}>
    <p className="catalog-muted">{price ? "将附上当前价格编码。" : "将附上当前查询条件。"}请勿填写患者、联系人或其他个人信息。</p>
    <Form.Item name="kind" label="反馈类型" rules={[{ required: true, message: "请选择反馈类型。" }]}>
      <Select virtual={false} options={Object.entries(feedbackKinds).map(([value, label]) => ({ value, label }))} />
    </Form.Item>
    <Form.Item name="message" label="反馈说明" rules={[{ required: true, whitespace: true, message: "请填写反馈说明。" }]}>
      <Input.TextArea rows={3} maxLength={feedbackMessageLimit} showCount />
    </Form.Item>
    <Form.Item name="evidence" label="依据线索（选填，仅运营可见）">
      <Input.TextArea rows={2} maxLength={feedbackEvidenceLimit}
        placeholder="例如公告名称、日期或原件页码" showCount />
    </Form.Item>
    {state.error && <Alert showIcon type="error" title={state.error} />}
    <Space wrap className="catalog-feedback-actions">
      <Button type="primary" htmlType="submit" loading={state.pending}>{state.error ? "重试提交" : "提交反馈"}</Button>
      {onClose && <Button onClick={onClose}>取消</Button>}
    </Space>
  </Form>;
}

export function FeedbackButton({ context }: { context: FeedbackContext }) {
  const [open, setOpen] = useState(false);
  return <>
    <Button onClick={() => setOpen(true)}>提交反馈</Button>
    <Modal title="提交反馈" open={open} onCancel={() => setOpen(false)} footer={null}
      width={520} destroyOnHidden mask={{ closable: false }}>
      <FeedbackForm context={context} onClose={() => setOpen(false)} />
    </Modal>
  </>;
}

export function FeedbackPage({ context }: { context: FeedbackContext }) {
  return <>
    <div className="catalog-return"><a href={feedbackCustomerPath(context)}>← 返回原页面</a></div>
    <section className="catalog-panel catalog-feedback-page">
      <h1>提交反馈</h1>
      <FeedbackForm context={context} />
    </section>
  </>;
}
