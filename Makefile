.PHONY: desktop help install build serve dev test check
.DEFAULT_GOAL := help

help:
	@printf '%s\n' 'make install  安装 Python 和前端依赖' 'make build    检查类型并构建前端' 'make serve    按需安装前端依赖、构建并启动 Web UI' 'make desktop  构建 macOS 本机应用' 'make dev      启动后端和 Vite 热更新，退出时一起停止' 'make test     运行前后端测试' 'make check    扫描原文维护状态（不调用模型）' '' '后端端口：AGENTIC_WIKI_WEB_PORT，默认 8765'

install:
	uv sync
	node scripts/install_web.mjs --force

build:
	npm --prefix web run build

serve:
	node scripts/install_web.mjs
	$(MAKE) build
	uv run python -m backend.server $(if $(filter 1,$(LAN)),--lan) $(if $(PUBLIC_ORIGIN),--public-origin "$$PUBLIC_ORIGIN")

desktop:
	uv sync
	node scripts/install_web.mjs
	$(MAKE) build
	bash scripts/build_desktop.sh

dev: build
	uv run python scripts/dev_web.py

test:
	uv run python -m unittest discover -s tests
	npm --prefix web test

check:
	uv run python scripts/lint.py
	uv run python scripts/check_maintenance.py
