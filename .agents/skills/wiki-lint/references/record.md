# 本次核验记录

每篇一个 JSON 文件，完成一篇就更新一篇。以下为字段示例，填写实际证据，不保留占位内容：

```json
{
  "doc_id": "文档 ID",
  "source": "索引中的原文路径或 URL",
  "version": "外部版本；本地资料可用 SHA256",
  "source_sha256": "本次阅读文件的完整 SHA256",
  "status": "located",
  "read_ranges": [{"path": "实际读取路径", "lines": [1, 80]}],
  "checks": [{"claim": "卡片待核对的主张", "evidence": "原文路径、行号或章节", "result": "核对结论"}],
  "findings": [{"severity": "warning", "location": "问题位置", "evidence": "依据", "impact": "影响", "suggestion": "修复建议"}],
  "unverified": ["具体未核验项及原因"],
  "reviewer": "实际执行模型或代理",
  "review_notes": []
}
```

`status` 使用 `located`（只定位）、`reading`（阅读中）、`partial`（仍有主张未核验）、`checked`（卡片主张已核对）。`checked` 不等于没有问题，也不等于独立证实原文事实。`findings` 和 `unverified` 无内容时用空列表，不以模板警示代替逐篇判断。

`read_ranges` 记录实际看到的范围，不包含工具截断部分；额外访问网页或 PDF 时在 checks 中记录 URL、版本与章节/页码。checks 应足以让主代理定位依据，相关主张可合并记录，不必逐句复制卡片。修正或撤回问题时在 review_notes 记录理由。

核对时保留卡片中影响语义的条件、先后顺序、比较对象和数值，不能先把主张概括成宽泛的方法介绍，再据主题相同判为一致。主代理抽查时同时查看卡片原句与证据，不只读 checks 的转述。

主题记录只需 slug、已核对的叙事/关联范围、结论、问题及未核验项。最终覆盖表与问题报告从记录汇总；运行记录不自动更新 maintenance.json，也不作为下一次完整 wiki-lint 跳过文档的依据。
