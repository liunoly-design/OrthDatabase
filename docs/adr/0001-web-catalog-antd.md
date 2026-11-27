# 骨科耗材 Web 查询与档案采用 React Ant Design

已决定，待实现。

现有访客 Web 由 Express 渲染 HTML。查询表和档案需要一致的表单、表格分页、键盘操作和状态反馈，后续在这两类页面渐进引入 React 与 Ant Design（`antd`），沿用现有服务入口和已发布数据。继续手写同类控件会增加维护成本，全站迁移会扩大兼容范围。

组件布局和交互遵循 Ant Design，正式字标、品牌视觉及语义色沿用现有 JieLabVI 3.0.0。版本和接入方式在实现时验证 React、TypeScript、现有 Express 构建、样式加载与 CSP 的兼容性后确定，保留现有页面安全边界。范围和行为验收见 [Web 查询与档案规格](../web-catalog-search-and-archive.md)。[Ant Design 表格](https://ant.design/components/table/) · [主题 token](https://ant.design/docs/react/customize-theme/) · [#26 品牌基线](../issue-26-acceptance.md#web-与小程序-vi)
