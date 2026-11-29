import { Button, Checkbox, Form, Input, Select, Typography } from "antd";
import type { PolicyAssessment, PolicyReview } from "../../contracts/policy-library-v1.d.ts";
import { policyIssuerLabels } from "../policy-display.ts";

type FieldPath = (string | number)[];
type AssessmentFields = PolicyAssessment & { note: string };

function TextField({ name, label, maxLength, type = "text" }: {
  name: FieldPath; label: string; maxLength?: number; type?: string;
}) {
  return <Form.Item name={name} label={label}>
    <Input type={type} maxLength={maxLength} />
  </Form.Item>;
}

function EvidenceFields({ name, label }: { name: FieldPath; label: string }) {
  return <>
    <TextField name={[...name, "text"]} label={label} maxLength={500} />
    <TextField name={[...name, "source_url"]} label={label + "链接"} type="url" />
  </>;
}

function ReferenceFields({ name, label }: { name: FieldPath; label: string }) {
  return <>
    <TextField name={[...name, "title"]} label={label + "标题"} maxLength={240} />
    <TextField name={[...name, "source_url"]} label={label + "官网链接"} type="url" />
    <TextField name={[...name, "version_id"]} label={label + "公开版本 ID（选填）"} maxLength={36} />
  </>;
}

export function PolicyAssessmentForm({ review, busy, save }: {
  review: PolicyReview | null; busy: boolean; save: (payload: PolicyReview) => void;
}) {
  return <section className="policy-ops-convert" aria-labelledby="policy-assessment">
    <Typography.Title id="policy-assessment" level={4}>发文层级与效力审核</Typography.Title>
    {review && <p>上次审核记录 {review.note}</p>}
    <Form<AssessmentFields> layout="vertical" className="policy-ops-form" disabled={busy}
      initialValues={review?.facts} onFinish={({ note, ...facts }) => save({ note, facts, revision: review?.revision ?? 0 })}>
      <Form.Item name="issuer_level" label="发文层级" extra="按原发文机关填写。">
        <Select allowClear options={Object.entries(policyIssuerLabels).map(([value, label]) => ({ value, label }))} />
      </Form.Item>
      <TextField name={["issuer"]} label="发文机关" maxLength={240} />
      <fieldset className="policy-ops-wide policy-ops-attachment">
        <legend>省级转发原文（选填）</legend>
        <ReferenceFields name={["forwarded_from"]} label="转发原文" />
      </fieldset>
      <TextField name={["effective_from"]} label="首次生效日期" type="date" />
      <Form.Item name="open_ended" label="效力期限" valuePropName="checked">
        <Checkbox>依据明确持续有效或执行至另行通知</Checkbox>
      </Form.Item>
      <EvidenceFields name={["effective_basis"]} label="生效依据" />
      <TextField name={["expires_on"]} label="整份文件开始失效的日期" type="date" />
      <EvidenceFields name={["expiry_basis"]} label="整份失效依据" />
      <div className="policy-ops-wide">
        <Form.List name="partial_expiries">
          {(rows, { add, remove }) => <>
            {rows.map(({ key, name }) => <fieldset className="policy-ops-attachment" key={key}>
              <legend>部分失效</legend>
              <TextField name={[name, "clause"]} label="失效条款或适用范围" maxLength={500} />
              <TextField name={[name, "paragraph_id"]} label="原段落编号（如 p-3，选填）" maxLength={16} />
              <TextField name={[name, "region"]} label="受影响地区" maxLength={120} />
              <TextField name={[name, "expires_on"]} label="条款开始失效的日期" type="date" />
              <EvidenceFields name={[name, "basis"]} label="部分失效依据" />
              <ReferenceFields name={[name, "subsequent"]} label="后续文件" />
              <Button onClick={() => remove(name)}>移除条款</Button>
            </fieldset>)}
            <Button disabled={busy || rows.length >= 30} onClick={() => add({})}>添加部分失效条款</Button>
          </>}
        </Form.List>
      </div>
      <Form.Item className="policy-ops-wide" name="note" label="审核记录" rules={[{ required: true, whitespace: true }]}>
        <Input maxLength={500} />
      </Form.Item>
      <Button type="primary" htmlType="submit" loading={busy}>保存审核</Button>
    </Form>
  </section>;
}
