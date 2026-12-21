.PHONY: build install install-restart check

TWIG_BIN ?= $(if $(CARGO_INSTALL_ROOT),$(CARGO_INSTALL_ROOT),$(if $(CARGO_HOME),$(CARGO_HOME),$(HOME)/.cargo))/bin/twig

build:
	cargo build --release --locked

install:
	@command -v tmux >/dev/null || { echo '未找到 tmux，请先安装 tmux 3.8 或更新版本。' >&2; exit 1; }
	@version=$$(tmux -V) || exit 1; \
	printf '%s\n' "$$version" | awk -F '[ .]' '/^tmux [0-9]+\.[0-9]+[a-z]?$$/ && ($$2+0 > 3 || ($$2+0 == 3 && $$3+0 >= 8)) { ok=1 } END { exit !ok }' || { \
		echo "Twig 需要 tmux >= 3.8，当前为 $${version}。macOS 可用 brew upgrade tmux 升级。运行中的服务端不会自动升级。" >&2; exit 1; }
	cargo install --path . --locked
	install -d "$(HOME)/.twig/controller/workspace/.agents/skills/twig-controller"
	install -m 644 skills/twig-controller/SKILL.md "$(HOME)/.twig/controller/workspace/.agents/skills/twig-controller/SKILL.md"
	@printf '%s\n' '安装完成。请确保 ~/.cargo/bin 在 PATH 中。' '启用 Zsh 补全：在 ~/.zshrc 的 compinit 初始化之后加入：' 'source <(COMPLETE=zsh twig)' '已配置过补全时，重新打开终端即可。'

install-restart: install
	"$(TWIG_BIN)" $(if $(CONFIG),--config "$(CONFIG)") daemon restart

check:
	cargo fmt --check
	cargo clippy --locked --all-targets -- -D warnings
	cargo test --locked
