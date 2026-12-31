"""把各运行时的轮次和消息事件合并到同一份会话记录。"""
MAX_OUTPUT_CHARS = 512_000
DELTA_FIELDS = {
    "item/agentMessage/delta": "text",
    "item/plan/delta": "text",
    "item/commandExecution/outputDelta": "aggregatedOutput",
}


def turn_for(threads, tid, turn_id):
    turns = threads.setdefault(tid, {"id": tid, "turns": []})["turns"]
    turn = next((t for t in turns if t["id"] == turn_id), None)
    if turn is None:
        turn = {"id": turn_id, "status": "inProgress", "items": []}
        turns.append(turn)
    return turn


def merge_item(items, item):
    existing = next((i for i in items if i["id"] == item["id"]), None)
    if existing is None:
        items.append(item)
    else:
        existing.update(item)


def merge_turn(turn, incoming):
    # A completion may include only the final message. Keep earlier tools and questions.
    for item in incoming.get("items", []):
        merge_item(turn["items"], item)
    turn.update({k: v for k, v in incoming.items() if k != "items"})
    if incoming.get("status") in ("failed", "interrupted"):
        for step in turn["items"]:
            if step.get("status") == "inProgress":
                step["status"] = incoming["status"]


def append_output(items, params, field):
    """Only existing, untruncated items can be replayed as pure appends."""
    item = next((i for i in items if i["id"] == params["itemId"]), None)
    created = item is None
    if created:
        item = {"id": params["itemId"], "type": "agentMessage", "text": ""}
        items.append(item)
    value = (item.get(field) or "") + params["delta"]
    if field == "aggregatedOutput" and len(value) > MAX_OUTPUT_CHARS:
        item[field] = "…（输出过长，已截断前部）…\n" + value[-MAX_OUTPUT_CHARS:]
        return None
    item[field] = value
    if not created:
        return {"turn": params["turnId"], "item": params["itemId"], "field": field, "text": params["delta"]}
