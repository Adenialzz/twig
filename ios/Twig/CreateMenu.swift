import SwiftUI

enum CreateAction: String, CaseIterable {
    case collect = "收录资料", note = "新建笔记", journal = "新建随笔", chat = "新建会话"

    var detail: String {
        switch self {
        case .collect: "从链接收录到 Wiki"
        case .note: "写入 Wiki 知识库"
        case .journal: "随手记录，自动保存"
        case .chat: "向 Agent 提问"
        }
    }

    var symbol: String {
        switch self {
        case .collect: "link"
        case .note: "doc.text"
        case .journal: "pencil.line"
        case .chat: "bubble.left.and.bubble.right"
        }
    }

    var tint: Color {
        switch self {
        case .collect: twigAccent
        case .note: .blue
        case .journal: .orange
        case .chat: .indigo
        }
    }
}

struct CreateMenu: View {
    let select: (CreateAction) -> Void
    @Environment(\.dismiss) private var dismiss
    @Environment(\.colorScheme) private var scheme
    @Environment(\.dynamicTypeSize) private var typeSize

    // 原色图标保留绿色底和白色加号，不随当前 Tab 的选中颜色变化。
    static let icon: UIImage = {
        let size = CGSize(width: 42, height: 42)
        return UIGraphicsImageRenderer(size: size).image { context in
            let canvas = context.cgContext
            canvas.setFillColor(UIColor(twigGreen).cgColor)
            canvas.fillEllipse(in: CGRect(origin: .zero, size: size))
            canvas.setStrokeColor(UIColor.white.cgColor)
            canvas.setLineWidth(2.8)
            canvas.setLineCap(.round)
            canvas.move(to: CGPoint(x: 12, y: 21))
            canvas.addLine(to: CGPoint(x: 30, y: 21))
            canvas.move(to: CGPoint(x: 21, y: 12))
            canvas.addLine(to: CGPoint(x: 21, y: 30))
            canvas.strokePath()
        }.withRenderingMode(.alwaysOriginal)
    }()

    var body: some View {
        ScrollView {
            VStack(spacing: 4) {
                HStack {
                    Spacer()
                    Button { dismiss() } label: {
                        Image(systemName: "xmark").font(.subheadline.bold())
                            .frame(width: 30, height: 30).background(.secondary.opacity(0.1), in: Circle())
                            .frame(width: 44, height: 44)
                    }.foregroundStyle(.secondary).accessibilityLabel("关闭")
                }
                LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: 12),
                                         count: typeSize.isAccessibilitySize ? 1 : 2), spacing: 12) {
                    ForEach(CreateAction.allCases, id: \.self) { item in
                        Button { select(item) } label: {
                            VStack(alignment: .leading, spacing: 4) {
                                Image(systemName: item.symbol).font(.title2.weight(.medium))
                                    .foregroundStyle(item.tint).frame(height: 28).padding(.bottom, 7)
                                Text(item.rawValue).font(.headline)
                                Text(item.detail).font(.caption).foregroundStyle(.secondary)
                            }
                            .frame(maxWidth: .infinity, minHeight: 86, alignment: .topLeading)
                            .padding(16)
                            .background(item.tint.opacity(scheme == .dark ? 0.18 : 0.085), in: RoundedRectangle(cornerRadius: 20))
                            .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                        .accessibilityLabel(item.rawValue).accessibilityHint(item.detail)
                    }
                }
            }.padding(.horizontal, 20).padding(.top, 10).padding(.bottom, 12)
        }
        .scrollBounceBehavior(.basedOnSize)
        .presentationBackground(Color(uiColor: .systemBackground))
        .presentationDragIndicator(.visible)
        .presentationDetents(typeSize.isAccessibilitySize ? [.large] : [.height(314), .large])
    }
}
