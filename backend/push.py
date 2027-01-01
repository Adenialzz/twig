"""可选 APNs 通知。仅发送事件类别，不发送项目、问题或会话正文。"""
from concurrent.futures import ThreadPoolExecutor
import logging
import os
from pathlib import Path
import time


class ApplePush:
    def __init__(self, lan):
        import httpx
        import jwt

        self.lan = lan
        self.jwt = jwt
        self.team = os.environ["TWIG_APNS_TEAM"]
        self.topic = os.environ["TWIG_APNS_TOPIC"]
        self.key_id = os.environ["TWIG_APNS_KEY_ID"]
        self.key = Path(os.environ["TWIG_APNS_KEY"]).read_bytes()
        host = {"development": "api.sandbox.push.apple.com", "production": "api.push.apple.com"}[
            os.environ.get("TWIG_APNS_ENV", "development")]
        self.client = httpx.Client(base_url="https://" + host, http2=True, timeout=8, trust_env=False)
        self.worker = ThreadPoolExecutor(max_workers=1, thread_name_prefix="apns")
        self.issued = 0
        self.authorization()

    def authorization(self):
        now = int(time.time())
        if now - self.issued >= 2700:
            self.token = self.jwt.encode({"iss": self.team, "iat": now}, self.key,
                                         algorithm="ES256", headers={"kid": self.key_id})
            self.issued = now
        return "bearer " + self.token

    def notify(self, message):
        for device in self.lan.subscribers():
            self.worker.submit(self.send, device, message)

    def send(self, device, message):
        if device not in self.lan.subscribers():
            return
        try:
            response = self.client.post("/3/device/" + device, headers={
                "authorization": self.authorization(), "apns-push-type": "alert",
                "apns-topic": self.topic, "apns-expiration": "0",
            }, json={"aps": {"alert": {"title": "Twig", "body": message}, "sound": "default"}})
            if response.status_code == 410:
                self.lan.unsubscribe(device)
            if response.status_code != 200:
                logging.warning("APNs 拒绝推送，状态码 %s", response.status_code)
        except Exception as error:
            logging.warning("APNs 发送失败：%s", type(error).__name__)

    def close(self):
        self.worker.shutdown(cancel_futures=True)
        self.client.close()
