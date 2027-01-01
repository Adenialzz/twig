import SwiftUI
import CoreImage

private struct Device: Decodable, Identifiable {
    let id, name, peer: String
}

private struct Status: Decodable {
    let port: Int
    let address: String?
    let fixed, awake, authenticated: Bool
    let proxy: String?
    let devices: [Device]
}

private func addresses() -> [String] {
    var first: UnsafeMutablePointer<ifaddrs>?
    guard getifaddrs(&first) == 0 else { return [] }
    defer { freeifaddrs(first) }
    var current = first
    var result: [String] = []
    while let item = current?.pointee {
        current = item.ifa_next
        guard let addr = item.ifa_addr, addr.pointee.sa_family == AF_INET,
              String(cString: item.ifa_name).hasPrefix("en") else { continue }
        var host = [CChar](repeating: 0, count: Int(NI_MAXHOST))
        if getnameinfo(addr, socklen_t(addr.pointee.sa_len), &host, socklen_t(host.count), nil, 0, NI_NUMERICHOST) == 0 {
            result.append(String(cString: host))
        }
    }
    return result
}

private func exchange(_ request: [String: Any]) throws -> Status {
    let fd = socket(AF_UNIX, SOCK_STREAM, 0)
    guard fd >= 0 else { throw URLError(.cannotConnectToHost) }
    defer { close(fd) }
    var addr = sockaddr_un()
    addr.sun_family = sa_family_t(AF_UNIX)
    let path = ".agent-wiki/mobile.sock"
    withUnsafeMutableBytes(of: &addr.sun_path) { $0.copyBytes(from: path.utf8CString.map { UInt8(bitPattern: $0) }) }
    let result = withUnsafePointer(to: &addr) {
        $0.withMemoryRebound(to: sockaddr.self, capacity: 1) {
            connect(fd, $0, socklen_t(MemoryLayout<sockaddr_un>.size))
        }
    }
    guard result == 0 else { throw URLError(.cannotConnectToHost) }
    var timeout = timeval(tv_sec: 4, tv_usec: 0)
    setsockopt(fd, SOL_SOCKET, SO_RCVTIMEO, &timeout, socklen_t(MemoryLayout.size(ofValue: timeout)))
    let file = FileHandle(fileDescriptor: fd, closeOnDealloc: false)
    try file.write(contentsOf: JSONSerialization.data(withJSONObject: request) + Data([10]))
    let data = try file.readToEnd() ?? Data()
    if let failure = try? JSONDecoder().decode([String: String].self, from: data), let message = failure["error"] {
        throw NSError(domain: "Twig", code: 1, userInfo: [NSLocalizedDescriptionKey: message])
    }
    return try JSONDecoder().decode(Status.self, from: data)
}

private struct SettingsView: View {
    @State private var status: Status?
    @State private var hosts = addresses()
    @State private var selected = ""
    @State private var password = ""
    @State private var error: String?
    @State private var busy = false

    private func request(_ action: String, _ fields: [String: Any] = [:]) {
        guard !busy else { return }
        busy = true
        var payload = fields
        payload["action"] = action
        Task {
            defer { busy = false }
            do {
                let reply = try await Task.detached { try exchange(payload) }.value
                status = reply
                if action == "enable" { password = "" }
                error = nil
            } catch { self.error = error.localizedDescription }
        }
    }

    private func qr(_ text: String) -> NSImage {
        let filter = CIFilter(name: "CIQRCodeGenerator", parameters: ["inputMessage": Data(text.utf8)])!
        let image = filter.outputImage!.transformed(by: .init(scaleX: 8, y: 8))
        return NSImage(cgImage: CIContext().createCGImage(image, from: image.extent)!, size: .zero)
    }

    var body: some View {
        Form {
            Section("连接手机") {
                Text("仅在可信网络开启。HTTP 明文传输密码与内容，登录后可以读写文件并执行命令。")
                    .font(.callout)
                if let status {
                    if status.address == nil && status.proxy == nil {
                        Picker("网络地址", selection: $selected) {
                            ForEach(hosts, id: \.self) { Text($0) }
                        }
                    }
                    let host = status.address ?? selected
                    if status.authenticated, let url = status.proxy ?? (host.isEmpty ? nil : "http://\(host):\(status.port)") {
                        HStack {
                            Image(nsImage: qr(url)).interpolation(.none).resizable()
                                .frame(width: 142, height: 142).padding(12).background(.white)
                            VStack(alignment: .leading, spacing: 10) {
                                Text(url).textSelection(.enabled)
                                Text("二维码只含地址。请用 Twig 扫码后输入密码。").font(.caption)
                                if !status.fixed {
                                    Button("关闭局域网并注销设备", role: .destructive) { request("disable") }
                                }
                            }
                        }
                    }
                    if status.fixed {
                        Text("监听方式由启动参数指定，请在终端管理服务。")
                    } else if status.address == nil {
                        SecureField("本次访问密码", text: $password)
                        Button("开启局域网访问") { request("enable", ["address": selected, "password": password]) }
                            .disabled(selected.isEmpty || password.isEmpty)
                    }
                }
            }
            if let status {
                Section("已登录设备") {
                    if status.devices.isEmpty { Text("暂无登录").foregroundStyle(.secondary) }
                    ForEach(status.devices) { device in
                        HStack {
                            Text(device.name)
                            Text(device.peer).foregroundStyle(.secondary)
                            Spacer()
                            Button("撤销") { request("revoke", ["device": device.id]) }
                        }
                    }
                }
                Section {
                    Toggle("Agent 工作时防止 Mac 空闲休眠", isOn: Binding(get: { status.awake },
                        set: { request("awake", ["enabled": $0]) }))
                    Text("仅对本次服务生效。合盖、手动休眠或断网仍可能中断连接。").font(.caption)
                }
            }
            if let error { Text(error).foregroundStyle(.red) }
            Button("刷新") {
                hosts = addresses()
                if !hosts.contains(selected) { selected = hosts.first ?? "" }
                request("status")
            }
        }.formStyle(.grouped).disabled(busy).frame(width: 490, height: 610)
            .onAppear { selected = hosts.first ?? ""; request("status") }
    }
}

@main
private struct MobileSettings: App {
    var body: some Scene {
        Window("Twig · 手机连接", id: "mobile") {
            SettingsView().onAppear {
                NSApp.setActivationPolicy(.regular)
                NSApp.activate(ignoringOtherApps: true)
            }.onDisappear { NSApp.terminate(nil) }
        }
    }
}
