from dataclasses import dataclass, field
from typing import Literal, Optional

DocType = Literal["user_note", "external_resource", "article"]
ResourceType = Literal["paper", "article", "docs", "product", "git_repo"]


@dataclass
class Document:
    doc_id: str  # 6 位随机字符串，分配后永不变
    doc_type: DocType  # 用户自己的笔记、外部资源或专题文章
    title: str
    topics: list[str]  # 所属 Topic.slug 列表（单一事实来源；Topic 侧不反向存）
    source: str  # user_note / article → 本地相对路径；external_resource → 远端 URL
    ingested_at: str  # ISO 时间戳
    updated_at: Optional[str] = None  # wiki 内容最近更新时间（含时区 ISO 时间戳）；历史未知留空
    source_created_at: Optional[str] = None  # 原文/笔记创建时间，取不到留空
    related_to: list[str] = field(default_factory=list)  # 相关文档的 doc_id 列表
    resource_type: Optional[ResourceType] = None  # external_resource 必填，其他类型不使用
    collections: list[str] = field(default_factory=list)  # 可选资料集列表，每篇可属多个，与技术主题独立


@dataclass
class Topic:
    slug: str  # 主键；同时是 wiki/topics/<slug>.md 的文件名
    description: str  # 一句话描述，用于跨 topic 浏览
