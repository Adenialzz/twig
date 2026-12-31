"""工作台与本地 API 共用的错误类型。"""


class AgentError(Exception):
    def __init__(self, message, status=400):
        super().__init__(message)
        self.status = status
