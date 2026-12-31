# 远程访问与安全部署指南

本文面向**单人自用、保留全部功能**（阅读、图谱、搜索、在线编辑、批注、Codex Agent 对话）的远程访问场景。

## 为什么不能直接用 `--lan` 暴露到公网

[backend/server.py](../backend/server.py) 默认只监听 `127.0.0.1`，开启 `--lan` 后支持局域网密码登录，但不适合直接裸露在公网：

1. **Agent 拥有完整本机权限**。[backend/agent.py](../backend/agent.py) 中 Codex 运行在 `danger-full-access` + `approvalPolicy: never` 模式，没有沙箱和审批拦截。谁能登录网页，谁就等同于拥有运行该服务的系统用户 Shell 权限。
2. **认证与限流偏弱**。[backend/lan.py](../backend/lan.py) 仅校验单密码且没有双因素认证（TOTP）；密码错误限流按连接来源 IP 计算，挂在反向代理后所有请求均来自 `127.0.0.1`，容易被外部试错触发全局锁定。
3. **明文 HTTP 与单进程承载**。后端基于 Python 标准库 `ThreadingHTTPServer`，不提供 TLS 加密，也不适合直接承接公网扫描与慢速攻击。

因此，安全远程访问的核心原则是：**不把 8765 端口直接暴露到公网**，把网络隔离或强认证挡在最外层。

## 首选方案：Tailscale 私有组网（零代码改动）

如果所有访问设备（手机、个人电脑、公司电脑）都能安装 Tailscale 客户端，这是最省事且攻击面最小的方案：

- **原理**：在主机和你的访问设备之间建立基于 WireGuard 的加密私有网络，公网上不开放任何入站端口，外人完全扫描不到服务。
- **费用**：Tailscale 个人免费版（Free）支持最多 3 个账号、100 台设备，不限流量，且包含 MagicDNS 和自动 HTTPS 证书（`tailscale serve`）。
- **部署位置**：家里常开的电脑（Mac mini / Linux）或任意云服务器均可。

### 1. 注册账号

访问 [tailscale.com](https://tailscale.com)，使用 GitHub、Google、Microsoft 或 Apple 账号登录。

### 2. 在运行知识库的主机上安装

**Linux（Ubuntu / Debian / 常见云服务器）：**

```bash
# 安装 Tailscale
curl -fsSL https://tailscale.com/install.sh | sh

# 启动并登录（终端会输出认证链接，在浏览器打开确认）
sudo tailscale up

# 查看这台主机的私有 IP（形如 100.x.y.z）
tailscale ip -4
```

**macOS：**

无需非国区 Apple ID，直接下载官方独立安装包 [pkgs.tailscale.com/stable/#macos](https://pkgs.tailscale.com/stable/#macos)（`.pkg`，带菜单栏图标），或通过 Homebrew 安装：

```bash
brew install --cask tailscale
```

安装后打开客户端并登录同一个账号。（若已有非国区 Apple ID，也可直接从 App Store 安装。）

### 3. 在访问设备上安装

- **iOS**：App Store 搜索 `Tailscale`（需使用非国区 Apple ID）。
- **Android**：通过 Google Play 或 [Tailscale Android 下载页](https://tailscale.com/download/android) 安装。
- **Windows / macOS**：从 [tailscale.com/download](https://tailscale.com/download) 下载安装包（macOS 推荐直接下载 `.pkg` 独立版或用 `brew install --cask tailscale`，无需非国区 Apple ID）。

在各设备上登录**同一个 Tailscale 账号**并开启连接开关。

### 4. 接入知识库

使用根目录的 `make serve` 启动服务（会自动按需安装前端依赖、构建 `web/dist/` 并启动后端），以下两种方式任选其一，均无需修改现有代码：

#### 方式 A：通过 `tailscale serve` 自动 HTTPS 访问（推荐，免密且不监听局域网）

后端只监听 `127.0.0.1`，同 Wi-Fi 的其他设备无法访问 8765 端口，安全边界交给 Tailscale 账号本身，无需每次设密码：

1. 在 Tailscale 控制台的 [DNS 设置](https://login.tailscale.com/admin/dns) 中启用 **MagicDNS** 与 **HTTPS Certificates**。
2. 在主机上将本机 `8765` 端口映射到 Tailscale 内网 HTTPS（只需配置一次）：

   ```bash
   tailscale serve --bg http://127.0.0.1:8765
   ```

   命令会返回专属地址，形如 `https://<主机名>.<tailnet>.ts.net`。
3. 单独传入 `PUBLIC_ORIGIN` 启动知识库（仅监听 `127.0.0.1`、免密码）：

   ```bash
   PUBLIC_ORIGIN=https://<主机名>.<tailnet>.ts.net make serve
   ```

   也可以把 `export PUBLIC_ORIGIN=https://<主机名>.<tailnet>.ts.net` 写入 `~/.zshrc` / `~/.bashrc`，之后直接运行 `make serve` 即可。

   > 注意：只使用 `tailscale serve`（仅对本人 Tailscale 设备可见），**不要开启 `tailscale funnel`**（Funnel 会把服务公开到全互联网）。若希望在 Tailscale 之上再叠加密码登录作为双保险，启动时加上 `LAN=1` 即可。

#### 方式 B：通过 Tailscale 私有 IP 直连

如果不想在控制台开启 HTTPS 证书，也可以直接通过私有 IP 访问。此方式监听 `0.0.0.0`，必须配合 `LAN=1` 设置登录密码：

```bash
LAN=1 make serve
```

在手机或另一台电脑浏览器访问：

```text
http://<主机 Tailscale IP>:8765
```

虽然地址为 `http://`，流量全程经由 Tailscale 的 WireGuard 加密隧道传输。

> [!note]- 国内网络与多 VPN 共存说明
>
> - **国内网络**：访问 Tailscale 控制台登录页或两端无法 P2P 直连而回退到海外 DERP 中继节点时，延迟可能偏高。如实际使用卡顿，可考虑自建国内 DERP 中继，或改用下文的纯浏览器访问方案。
> - **与其他 VPN / 代理软件共存**：
>   - **手机（iOS / Android）**：系统底层同一时间只允许开启一个 VPN 通道，打开 Tailscale 会顶掉小火箭、Clash、Surge 或公司 VPN，需要按需切换。
>   - **电脑（macOS / Windows / Linux）**：代理软件使用系统代理模式（非 TUN 模式）时可直接共存；若开启 TUN / 增强模式，在代理软件规则中将 `100.64.0.0/10` 与 `*.ts.net` 设为直连（绕过）即可共存。公司全隧道 VPN 可能会拦截 Tailscale 流量。

## 备选方案：设备无法安装客户端时（纯浏览器访问）

如果公司电脑等访问端不允许安装组网软件，只能通过浏览器输入网址访问，推荐把知识库和 Codex 部署在单台云服务器上，后端只监听 `127.0.0.1`，并在前端加一层 HTTPS 与强认证网关：

| 方案 | 架构 | 适用情况 |
| --- | --- | --- |
| **Cloudflare Tunnel + Access** | 浏览器 → Cloudflare HTTPS & Access（邮箱验证码 / OAuth）→ `cloudflared` 出站隧道 → 本机 `127.0.0.1:8765` | 最省配置，无需开放服务器入站端口，免费自带 HTTPS 与登录门禁；需准备一个托管在 Cloudflare 的域名，海外云服务器访问模型 API 也更直接 |
| **自建 Caddy + Authelia** | 浏览器 → Caddy（自动 HTTPS + forward-auth）→ Authelia（密码 + 手机 TOTP 验证码）→ 本机 `127.0.0.1:8765` | 全链路自控，适合中国大陆云服务器直连；需注意内地服务器绑定域名涉及 ICP 备案，且需确认所在网络可正常调用 Codex 所需模型服务 |

使用纯浏览器方案时，务必遵守以下约束：

- 网关层保护所有路径（包括 `/api/*`、`/source/*`、`/wiki/*` 与 `HEAD` 请求），认证服务异常时直接拒绝访问，不降级放行。
- 反向代理需保留长轮询超时余量（`/api/agent/state` 单次等待最长约 20 秒），并启用 `gzip` / `zstd` 压缩。
- 不要通过放宽 CORS 或移除 `Origin` 校验来绕过代理配置问题；服务端继续配合 `--lan --public-origin https://<你的域名>` 校验来源。

## 运行安全底线与运维建议

无论选择哪种网络入口，只要远程保留 Codex Agent 功能，建议同步落实以下三项：

1. **进程与文件系统隔离**。使用独立的低权限普通用户或 Docker 容器运行后端与 Codex，不要以 `root` 运行，也不要把无关的个人敏感目录挂载进容器，将 Agent 无沙箱模式的影响范围限制在工作目录内。
2. **后台常驻配置**。当前 `--lan` 模式启动时会通过终端交互输入密码（`getpass`），直接放进 `systemd`、`launchd` 或容器自动启动时会阻塞。需要 24 小时无人值守常驻时，先改造为从环境变量/密钥文件读取密码，或仅在信任的本机认证网关之后免二次输入。
3. **定期 Git 备份**。知识库内容均为纯文本与静态资源，建议定期推送到私有 Git 仓库；Codex 登录凭据与服务密钥保存在仓库外部，不随知识库提交。
