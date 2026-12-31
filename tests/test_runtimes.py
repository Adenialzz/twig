"""在临时项目中模拟两个本机协议，不调用模型。"""
import json
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from backend.agent import AgentError, AgentService


class RuntimeTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.agent = AgentService(self.root)
        env = patch.dict(os.environ, PATH=tmp.name + os.pathsep + os.environ["PATH"])
        env.start()
        self.addCleanup(env.stop)
        self.addCleanup(self.agent.close)

    def cli(self, name, content, *, mock_catalog=True):
        if name == "dsh" and mock_catalog:
            catalog = patch("backend.agent.dsh_models", return_value=[
                {"model": '["deepseek-official","deepseek-flash"]', "efforts": ["high"], "default_effort": "off"}
            ])
            catalog.start()
            self.addCleanup(catalog.stop)
        path = self.root / name
        path.write_text("#!/usr/bin/env python3\nimport json, sys, time\n" + content)
        path.chmod(0o700)

    def wait(self, tid):
        with self.agent.condition:
            self.assertTrue(self.agent.condition.wait_for(lambda: tid not in self.agent.active, timeout=5))
        return self.agent.state(tid)["thread"]["turns"]

    def test_parallel_stop_disconnect_and_offline_history(self):
        self.cli("dsh", '''
assert 'AGENTS.md' in sys.stdin.read()
print('{"type":"session","sessionId":"native"}', flush=True)
time.sleep(20)
''')
        self.cli("agy", '''
for line in sys.stdin:
    msg=json.loads(line)
    method=msg["method"]
    result={}
    if method=="session/new":
        result={"sessionId":"native"}
    if method=="session/resume":
        assert msg["params"]["sessionId"]=="native"
    if method=="session/prompt":
        for text in ["多","轮"]:
            print(json.dumps({"method":"session/update","params":{"update":{
                "sessionUpdate":"agent_message_chunk","content":{"type":"text","text":text}}}}))
        result={"stopReason":"end_turn"}
    print(json.dumps({"id":msg["id"],"result":result}),flush=True)
''')
        first = self.agent.send({"runtime": "dsh", "text": "开始"})["thread_id"]
        with self.agent.condition:
            self.assertTrue(self.agent.condition.wait_for(lambda: self.agent.records[first].get("native_id"), 3))
        second = self.agent.send({"runtime": "agy", "text": "另外一个任务"})["thread_id"]
        self.assertEqual(self.agent.records[second]["model"], "gemini-4-hydrogen-high")
        self.agent._disconnected("Codex 已退出")
        self.assertIn(first, self.agent.active)
        with self.assertRaisesRegex(AgentError, "已有任务"):
            self.agent.send({"thread_id": first, "text": "重复"})
        self.agent.stop(first)
        self.assertEqual(self.wait(first)[0]["status"], "interrupted")
        self.assertEqual(self.wait(second)[0]["items"][-1]["text"], "多轮")
        self.agent = AgentService(self.root)
        self.addCleanup(self.agent.close)
        with self.assertRaisesRegex(AgentError, "切换运行时"):
            self.agent.send({"thread_id": second, "runtime": "codex", "text": "切换"})
        self.agent.send({"thread_id": second, "text": "继续"})
        turns = self.wait(second)
        self.assertEqual([t["status"] for t in turns], ["completed", "completed"])
        with patch.dict(os.environ, PATH=""):
            self.assertEqual(AgentService(self.root).state(second)["thread"]["turns"], turns)

    def test_dsh_tool_and_resume(self):
        self.cli("dsh", '''
from pathlib import Path
rows = json.loads(Path(sys.argv[sys.argv.index("--patch")+1]).read_text())
assert rows[0]["config"] == {"provider":"deepseek-official","model":"deepseek-flash","reasoningEffort":"high"}
prompt=sys.stdin.read()
if prompt.endswith("继续"):
    assert sys.argv[sys.argv.index("--session-id")+1]=="native"
assert "danger-full-access" in sys.argv
print('{"type":"session","sessionId":"native"}')
print('{"type":"tool_call","callId":"t","tool":"read"}')
print('{"type":"tool_result","callId":"t","status":"completed","result":"ok"}')
print('{"type":"text","text":"done"}')
print('{"type":"final","reason":{"kind":"completed"},"text":"done"}')
''')
        tid = self.agent.send({"text": "开始", "runtime": "dsh"})["thread_id"]
        items = self.wait(tid)[0]["items"]
        self.assertEqual([item["type"] for item in items], ["userMessage", "mcpToolCall", "agentMessage"])
        self.assertEqual(items[1]["result"], "ok")
        self.agent.manage_session({"thread_id": tid, "action": "archive"})
        self.agent.send({"thread_id": tid, "text": "继续"})
        self.assertEqual(self.wait(tid)[1]["status"], "completed")
        self.assertFalse(self.agent.records[tid].get("archived"))

    def test_dsh_selection_is_scoped_to_turn_and_survives_restart(self):
        self.cli("dsh", '''
from pathlib import Path
path = Path(sys.argv[sys.argv.index("--patch") + 1])
rows = json.loads(path.read_text())
if rows[0]["id"] == "headless-runner":
    assert rows[0]["disabled"] and Path(rows[1]["insert"][0]["name"]).exists()
    print(json.dumps([{"model": '["test","pro"]', "name": "Pro", "efforts": ["low","high"]}]))
    sys.exit()
assert rows == [{"id":"agent-default-model","config":{"provider":"test","model":"pro","reasoningEffort":"low"}}]
Path("patch-path").write_text(str(path))
print('{"type":"session","sessionId":"native"}')
print('{"type":"final","reason":{"kind":"completed"},"text":"done"}')
''', mock_catalog=False)
        model = self.agent.models("dsh")["models"][0]["model"]
        for choice, effort in [(model, "max"), ("unknown", "low")]:
            with self.assertRaises(AgentError):
                self.agent.send({"runtime": "dsh", "text": "开始", "model": choice, "effort": effort})
        self.assertFalse(self.agent.active)
        tid = self.agent.send({"runtime": "dsh", "text": "开始", "model": model, "effort": "low"})["thread_id"]
        self.assertEqual(self.wait(tid)[0]["status"], "completed")
        self.assertFalse(Path((self.root / "patch-path").read_text()).exists())
        self.agent = AgentService(self.root)
        self.addCleanup(self.agent.close)
        self.agent.send({"thread_id": tid, "text": "继续"})
        self.assertEqual(self.wait(tid)[1]["status"], "completed")
        self.assertEqual(self.agent.records[tid]["effort"], "low")

    def test_failure_preserves_user_message(self):
        self.cli("dsh", '''print('{"type":"error","message":"未登录"}')''')
        tid = self.agent.send({"text": "问题", "runtime": "dsh"})["thread_id"]
        self.assertEqual(self.wait(tid)[0]["status"], "failed")
        self.assertEqual(self.agent.records[tid]["error"], "未登录")
        self.assertEqual(AgentService(self.root).state(tid)["thread"]["turns"][0]["items"][0]["content"][0]["text"], "问题")

    def test_native_dsh_skill_catalog_and_prompt(self):
        self.cli("dsh", '''
from pathlib import Path
if "--json" not in sys.argv:
    rows = json.loads(Path(sys.argv[sys.argv.index("--patch")+1]).read_text())
    assert rows[1]["insert"][0]["config"]["skills"]
    print(json.dumps({"skills":[{"name":"virtual","description":"原生技能","path":""}],"errors":[]}))
else:
    prompt=sys.stdin.read()
    assert "AGENTS.md" in prompt and prompt.endswith("/virtual 帮忙")
    assert "请先读取并使用技能" not in prompt
    print('{"type":"session","sessionId":"native"}')
    print('{"type":"final","reason":{"kind":"completed"},"text":"done"}')
''')
        skills = self.agent.skills(runtime="dsh")["skills"]
        self.assertEqual([entry["name"] for entry in skills], ["virtual"])
        with self.assertRaises(AgentError):
            self.agent.send({"runtime": "dsh", "text": "/virtual", "skills": [{"name": "virtual", "path": "/invalid"}]})
        tid = self.agent.send({"runtime": "dsh", "text": "/virtual 帮忙", "skills": skills})["thread_id"]
        self.assertEqual(self.wait(tid)[0]["status"], "completed")
        self.assertEqual(self.wait(tid)[0]["items"][0]["content"][0]["text"], "/virtual 帮忙")

    def test_acp_command_discovery_before_and_after_session_response(self):
        self.cli("agy", '''
from pathlib import Path
cwd = Path.cwd()
discover = "--dangerously-skip-permissions" not in sys.argv
for line in sys.stdin:
    msg=json.loads(line)
    method, params = msg["method"], msg["params"]
    result={}
    if method=="initialize":
        result={"agentCapabilities":{"sessionCapabilities":{"close":True}}}
    if method=="session/new":
        assert params["cwd"]==str(cwd)
        result={"sessionId":"native"}
        if discover:
            assert not (cwd/"closed").exists()
            event={"method":"session/update","params":{"sessionId":"native","update":{
                "sessionUpdate":"available_commands_update",
                "availableCommands":[{"name":"native-"+cwd.name,"description":"原生说明"}]}}}
            if cwd.name=="early": print(json.dumps(event),flush=True)
        else:
            assert "AGENTS.md" not in str(params)
    if method=="session/close":
        assert discover and params["sessionId"]=="native"
        (cwd/"closed").touch()
    if method=="session/prompt":
        assert not discover and params["prompt"][0]["text"]=="/native-late 任务"
        result={"stopReason":"end_turn"}
    print(json.dumps({"id":msg["id"],"result":result}),flush=True)
    if method=="session/new" and discover and cwd.name=="late": print(json.dumps(event),flush=True)
''')
        for name in ["early", "late"]:
            self.agent.projects({"action":"create","name":name,"path":str(self.root)})
            skills = self.agent.skills(name,"agy")["skills"]
            self.assertTrue((self.root/name/"closed").exists())
            self.assertEqual(skills,[{"name":"native-"+name,"description":"原生说明","path":""}])
        self.assertFalse(self.agent.records)
        tid = self.agent.send({"workspace":"late","runtime":"agy","text":"/native-late 任务","skills":skills})["thread_id"]
        self.assertEqual(self.wait(tid)[0]["status"], "completed")

    def test_skill_discovery_error_never_falls_back_to_directory_scan(self):
        with patch("backend.agent.agy_skills",side_effect=RuntimeError("offline")):
            with self.assertRaisesRegex(AgentError,"原生技能"):
                self.agent.skills(runtime="agy")
        self.assertEqual(self.agent.skill_cache,{})
