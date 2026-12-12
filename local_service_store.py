"""Local records for the single-user Jiaowoxin application."""
import json
import os
import re
from pathlib import Path
from threading import Lock
from uuid import uuid4


LOCAL_TITLES = {"booking": "咨询意向（未提交）", "waitlist": "候补意向（未提交）"}


class LocalServiceStore:
    def __init__(self, path, base_schedule):
        self.path = Path(path)
        self.base_schedule = base_schedule
        self.lock = Lock()

    def _read(self):
        if not self.path.exists():
            return {"slots": [], "booking": None, "waitlist": None}
        data = json.loads(self.path.read_text(encoding="utf-8"))
        for key, title in LOCAL_TITLES.items():
            record = data.get(key)
            if record and record.get("id", "").startswith("LOCAL-"):
                record["title"] = title
        return data

    def snapshot(self):
        with self.lock:
            return self._read()

    def apply(self, operation, payload):
        with self.lock:
            data = self._read()
            base = self.base_schedule() if callable(self.base_schedule) else self.base_schedule
            schedule = base + data["slots"]
            if operation == "publish":
                rows = payload.get("slots")
                if not isinstance(rows, list) or not 1 <= len(rows) <= 200:
                    raise ValueError("请提交 1 至 200 条排班。")
                for row in rows:
                    slot = self._validate_slot(row, schedule)
                    schedule.append(slot)
                    data["slots"].append(slot)
            elif operation == "book":
                slot = next((row for row in schedule if row["id"] == payload.get("slotId")), None)
                if slot is None:
                    raise ValueError("该时段已不可用，请重新选择。")
                key = "waitlist" if slot["full"] else "booking"
                if data[key] and data[key]["status"] != "cancelled":
                    raise ValueError("已保存一条本机意向，请先查看原有记录。")
                data[key] = {
                    "id": "LOCAL-" + uuid4().hex[:8].upper(),
                    "title": LOCAL_TITLES[key],
                    "status": "waiting" if slot["full"] else "booked",
                    "slot": slot,
                }
            elif operation == "cancel":
                record = next(
                    (data[key] for key in ("booking", "waitlist")
                     if data[key] and data[key]["id"] == payload.get("id")),
                    None,
                )
                if not record or record["status"] not in ("booked", "waiting"):
                    raise ValueError("该事项已取消或不存在。")
                record["status"] = "cancelled"
            self.path.parent.mkdir(parents=True, exist_ok=True)
            temporary = self.path.with_suffix(".tmp")
            temporary.write_text(json.dumps(data, ensure_ascii=False), encoding="utf-8")
            os.replace(temporary, self.path)
            return data

    @staticmethod
    def _validate_slot(row, schedule):
        keys = ("person", "date", "time", "end", "location", "topic")
        if not isinstance(row, dict) or any(
            not isinstance(row.get(key), str) or not 1 <= len(row[key].strip()) <= 100
            for key in keys
        ):
            raise ValueError("排班缺少咨询师、时段或地点。")
        slot = {key: row[key].strip() for key in keys}
        date, start, end = slot["date"], slot["time"], slot["end"]
        time_pattern = r"(?:[01]\d|2[0-3]):[0-5]\d"
        if date not in [f"周{day}" for day in "一二三四五六日"] or not (
            re.fullmatch(time_pattern, start) and re.fullmatch(time_pattern, end) and start < end
        ):
            raise ValueError("请核对排班日期和开始、结束时间。")
        for other in schedule:
            if other["date"] != date or other["time"] >= end:
                continue
            if start >= other["end"] if other.get("end") else start > other["time"]:
                continue
            if other["person"] == slot["person"]:
                raise ValueError("咨询师时段冲突，请核对后再发布。")
            if slot["location"] != "线上" and slot["location"] == other.get("location"):
                raise ValueError("咨询室时段冲突，请核对后再发布。")
        return {**slot, "id": "slot-" + uuid4().hex, "full": False}
