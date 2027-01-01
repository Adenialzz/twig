# Twig iPhone 客户端

局域网安装步骤见 [README](../README.md#iphone-局域网原型)。默认不启用外网访问、推送和自动下载。本页记录独立测试这三项能力的方式。

## 已有 HTTPS 入口

在 Mac 上先构建 Web 资源，再用带密码的回环模式启动后端。下面的地址是示例，请改为自己控制的 HTTPS 来源。

```bash
uv run python -m backend.server --proxy-login --public-origin https://twig.example.org
```

将可信的本机反向代理上游设为 `http://127.0.0.1:8765`，保留外部 Host、Origin、Cookie 和请求标记。事件流需要关闭缓冲。代理负责 TLS 和外层访问控制。手机填写相同 HTTPS 地址并输入本次密码。此模式下 Mac 本机也要登录。服务没有自动申请域名、配置证书或开通隧道。

不要单独用 `--public-origin` 将服务发布到公网。单独使用该参数会沿用私有反向代理的免密码行为。原生客户端不跟随登录重定向，要求浏览器交互登录的 Cloudflare Access 配置还需要额外的身份接入。不要关闭外层认证来绕过这一限制。

## 可选 Apple 推送

普通局域网测试无需启用推送。启用时使用支持 Push Notifications 的应用标识和开发团队，主应用签名使用 [开发环境权限文件](../ios/Push.entitlements)。分享扩展不申请推送权限。生产环境需使用相匹配的签名、权限和 APNs 环境。

后端通过 [Apple 的令牌认证](https://developer.apple.com/documentation/usernotifications/establishing-a-token-based-connection-to-apns) 连接 [APNs HTTP/2 接口](https://developer.apple.com/documentation/usernotifications/sending-notification-requests-to-apns)。在启动后端的终端设置以下变量，私钥文件应放在仓库和知识库之外。

| 变量 | 内容 |
| --- | --- |
| `TWIG_APNS_KEY` | APNs 签名密钥文件的绝对路径 |
| `TWIG_APNS_KEY_ID` | 密钥标识 |
| `TWIG_APNS_TEAM` | 开发团队标识 |
| `TWIG_APNS_TOPIC` | Twig 主应用的 Bundle Identifier |
| `TWIG_APNS_ENV` | 默认 `development`，生产环境用 `production` |

使用 `uv run --extra push python -m backend.server --lan`，或把 `--lan` 换成上文的两个代理参数。Mac 菜单临时开启的监听不加载推送配置。Agent 与后端使用同一系统账户，具备读取该账户可访问文件的能力，选择密钥存放环境时应考虑这一点。

在手机「设置」中开启任务通知。等待用户处理和轮次结束会产生不同提示。通知不含项目名、文件名和对话正文。订阅随本次登录失效。重启主机服务后需重新登录并开启。关闭通知或撤销登录后不再向该订阅发送新通知，已交给 Apple 的消息可能仍会送达。

## 验收清单

- [ ] Mac 端选择 Wi-Fi 地址，打开局域网，手机扫码确认地址。空密码和错误密码不能读取资料。
- [ ] 桌面创建任务，手机续聊同一会话。两个项目同时运行时，插话和停止只影响指定任务。桌面先回答后，手机不重复提交。
- [ ] 手机锁屏、断网再恢复，任务留在主机上，恢复后补齐消息。分别在续聊和新建时模拟丢失回执，沿用原编号重试。
- [ ] 搜索同一份 Wiki，查看卡片、原文、公式、代码、Mermaid 和交互组件。保存笔记后桌面刷新可见。分享文字和网页链接，分别测试取消、记笔记和发送给 Agent。
- [ ] 手动保存离线副本。关闭网络，重启客户端，从登录页进入离线阅读，核对 Markdown 正文，再左滑删除。
- [ ] Mac 撤销一个登录，确认其事件流和写操作失效，其他登录仍正常。关闭临时局域网监听后本机任务继续。
- [ ] 配好可信 HTTPS 入口后在非局域网连接。没有合法会话的请求应被拒绝，正常会话可读取流式输出。
- [ ] 配好 APNs 后在真机上测试后台通知、关闭通知和撤销登录。

在仓库目录运行 `uv run --extra push python -m unittest discover -s tests` 和 `uv run python -m tests.ios_smoke`。前者需要已构建的 Web 静态资源，后者需要 Mac 上的 Swift 编译器。测试使用临时知识库和模拟运行时，不访问真实 APNs。
