"""Role boundaries and the full life cycle with a simulated Shanghai clock."""
from concurrent.futures import ThreadPoolExecutor
from unittest import TestCase
from unittest.mock import patch, AsyncMock
from datetime import datetime
import test_member_auth as auth
from campus import care, business


class CareTests(TestCase):
    new, session, headers, post, enter, agree = (getattr(auth.MemberTests,n) for n in
        ("new","session","headers","post","enter","agree"))

    def setUp(self):
        auth.MemberTests.setUp(self)
        self.now = int(datetime(2027,1,4,8,tzinfo=care.TZ).timestamp())
        self.admin,self.lead,self.a,self.b,self.other=[self.new() for _ in range(5)]
        for i,c in enumerate([self.admin,self.lead,self.a,self.b,self.other]):
            self.enter("register",dict(auth.USER,username=f"Sample{i}"),c)
            with patch.object(business,"model_enabled",return_value=True):
                self.agree(c,model=True)
        with self.store.tx() as db:
            care.grant(db,self.store,"Sample0",True)
        self.enter("login",dict(auth.USER,username="Sample0"),self.admin)
        for i in [1,4]:
            self.call(self.admin,"profile",username=f"Sample{i}",name=f"老师{i}",topics="学习",approach="倾听",campus="闵行",mode="线上")
        self.slot=dict(kind="slot",start="2027-01-04T08:02",campus="闵行",mode="线下")
        self.event=dict(self.slot,kind="open",end="2027-01-04T08:05",capacity=1,room="学生活动室",title="慢下来",pre="期待",post="感受")

    def call(self,c,action="view",code=200,**data):
        response=self.post("/api/care",dict(data,action=action),c)
        self.assertEqual(response.status_code,code,response.text[:300])
        return response.json()

    def approve(self,params):
        item=self.call(self.lead,"submit",**params)["items"][-1]
        key=item["id"]
        self.assertEqual(self.call(self.a)["items"],[])
        self.call(self.admin,"decide",approve=True,id=key)
        return key

    def test_booking_and_conflicts(self):
        key=self.approve(self.slot)
        conflict=self.call(self.lead,"submit",**self.slot)["items"][-1]
        self.assertIn("conflict",conflict)
        self.call(self.admin,"decide",409,approve=True,id=conflict["id"])
        self.call(self.admin,"decide",approve=False,reason="重叠",id=conflict["id"])
        self.assertEqual(self.call(self.lead)["items"][-1]["reason"],"重叠")
        second=self.call(self.other,"submit",**self.slot)["items"][0]
        self.assertNotEqual(second["suggestion"],"咨询室 01")
        with ThreadPoolExecutor(2) as pool:
            codes=list(pool.map(lambda c:self.post("/api/care",{"action":"join","id":key},c).status_code,[self.a,self.b]))
        self.assertEqual(sorted(codes),[200,409])
        winner=[self.a,self.b][codes.index(200)]
        self.call(winner,"join",409,id=key)
        t=self.call(self.lead)["items"][0]["tickets"][0]
        self.assertEqual(set(t),{"id","state"})
        self.call(self.other,"attend",403,id=t["id"])
        self.call(self.lead,"attend",422,id=t["id"])
        self.now+=60*53
        for i,c in enumerate([self.admin,self.lead,self.a,self.b]):
            self.enter("login",dict(auth.USER,username=f"Sample{i}"),c)
        self.call(self.lead,"attend",id=t["id"])
        self.call(winner,"respond",score=5,id=t["id"])
        self.assertEqual(self.call(self.admin)["stats"]["consult"]["valid"],1)

    def test_groups_privacy_waitlist_archive(self):
        key=self.approve(self.event)
        ticket=self.call(self.a,"join",id=key)["items"][0]["tickets"][0]
        other=self.call(self.b,"join",id=key)["items"][0]["tickets"][0]
        self.assertEqual(other["state"],"waiting")
        self.call(self.a,"cancel",id=ticket["id"])
        self.assertEqual(self.call(self.b)["items"][0]["tickets"][0]["state"],"confirmed")
        self.call(self.lead,"attend",id=other["id"])
        self.now+=360
        self.call(self.b,"respond",id=other["id"],score=4,gain="未授权文本",answer="后测")
        self.call(self.b,"respond",409,id=other["id"],score=1)
        with patch.object(business,"model_enabled",return_value=True),patch.object(business,"_receive",new_callable=AsyncMock,
                return_value='{"gain":"有所收获","pain":"未提及","next":"听取意见"}') as llm:
            result=self.call(self.admin,"review",id=key)
            self.assertTrue(result["ai"])
            self.assertNotIn("未授权文本",str(llm.call_args))
        draft=result["draft"]
        self.assertEqual(draft["counts"]["coverage"],100)
        self.call(self.lead,"archive",id=key,**draft)
        self.call(self.lead,"archive",409,id=key,**draft)
        self.assertNotIn("未授权文本",str(self.call(self.a)))

    def test_screening_and_feedback(self):
        key=self.approve(dict(self.event,kind="closed"))
        ticket=self.call(self.a,"join",id=key,answer="前测")["items"][0]["tickets"][0]
        self.assertEqual(ticket["state"],"screening")
        self.assertNotIn("前测",str(self.call(self.admin)))
        self.assertEqual(self.call(self.lead)["items"][0]["tickets"][0]["answer"],"前测")
        with self.store.tx() as db:
            protected=db.execute("SELECT answer FROM care_ticket WHERE id=?",(ticket["id"],)).fetchone()[0]
            self.assertIsInstance(protected, bytes)
            self.assertNotIn("前测".encode(), protected)
        self.call(self.other,"accept",403,id=ticket["id"])
        self.call(self.lead,"accept",id=ticket["id"])
        self.call(self.a,"note",content="测试 13800001234",kind="问题反馈")
        note=self.call(self.admin)["notes"][0]
        self.assertNotIn("13800001234",str(note))
        self.call(self.admin,"resolve",id=note["id"],state="已解决")
        self.assertNotIn("notes",self.call(self.lead))
        self.call(self.a,"decide",403,id=key,approve=True)
        self.call(self.admin,"resource",422,kind="音乐",content="javascript:test",title="音乐")
        self.call(self.admin,"resource",kind="文章",title="测试",content="内容")
        self.assertTrue(self.call(self.a)["resources"])
        self.enter("guest",{},self.client)
        self.agree()
        self.call(self.client,"join",403,id=key)

    def test_cancel_before_withdrawal_keeps_notice(self):
        key=self.approve(self.slot)
        t=self.call(self.a,"join",id=key)["items"][0]["tickets"][0]
        stop=self.call(self.lead,"submit",kind="stop",target=key)
        stop_id=next(x["id"] for x in stop["items"] if x["kind"]=="stop")
        self.call(self.admin,"decide",409,id=stop_id,approve=True)
        self.call(self.admin,"cancel",id=t["id"],reason="请另选时段")
        self.call(self.admin,"decide",id=stop_id,approve=True)
        self.assertEqual(self.call(self.a)["items"][0]["tickets"][0]["reason"],"请另选时段")
        self.assertEqual(self.call(self.b)["items"],[])

    def test_schedule_and_daily(self):
        key=self.approve(dict(self.slot,start="2027-01-13T18:00"))
        draft=self.call(self.lead,"parse",text="下周三晚有督导停诊，改周四下午线上")["draft"]
        self.assertEqual((draft["target"],draft["start"],draft["mode"]),(key,"2027-01-14T14:00","线上"))
        changed=self.call(self.lead,"submit",**draft)["items"][-1]
        self.call(self.admin,"decide",id=changed["id"],approve=True)
        self.assertEqual(len(self.call(self.a)["items"]),1)
        with patch.object(business,"model_enabled",return_value=True),patch.object(business,"_receive",new_callable=AsyncMock,
                return_value="今天我去散步了。"):
            self.assertEqual(self.post("/api/daily",{"texts":["我去散步"]},self.a).json()["text"],"今天我去散步了。")
            self.assertEqual(self.post("/api/daily",{"texts":["我去散步"],"history":[]},self.a).status_code,400)

    def test_rebook_cancelled_slot(self):
        key=self.approve(self.slot)
        ticket=self.call(self.a,"join",id=key)["items"][0]["tickets"][0]
        self.call(self.a,"cancel",id=ticket["id"])
        self.call(self.b,"join",id=key)
        self.call(self.a,"join",409,id=key)
        self.assertEqual(self.call(self.a)["items"][0]["tickets"][0]["state"],"cancelled")
        self.call(self.b,"cancel",id=self.call(self.b)["items"][0]["tickets"][0]["id"])
        new=self.call(self.a,"join",id=key)["items"][0]["tickets"][0]
        self.assertNotEqual(ticket["id"],new["id"])
        self.assertEqual(new["state"],"confirmed")
        self.call(self.a,"join",409,id=key)

    def test_offline_same_day_and_sunday(self):
        key=self.approve(dict(self.slot,start="2027-01-17T14:00",mode="线上"))
        for text in ("下周天下午2点改到4点半","下周日14:00调整至16:30"):
            d=self.call(self.lead,"parse",text=text)["draft"]
            self.assertEqual((d["kind"],d["target"],d["start"],d["mode"]),
                             ("slot",key,"2027-01-17T16:30","线上"))
        self.assertEqual(self.call(self.lead,"parse",text="下周天14:00停诊")["draft"]["kind"],"stop")
        self.call(self.lead,"parse",422,text="下周天14:00调整")
