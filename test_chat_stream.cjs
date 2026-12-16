// Exercise the actual browser chat handler with a streamed server response.
// Run: node --test test_chat_stream.cjs
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const html = fs.readFileSync(path.join(__dirname, '心理中心智能体交互原型.html'), 'utf8');
const handlers = html.slice(html.indexOf('async function readChatStream('), html.indexOf('function modal('));
const decline = html.slice(html.indexOf('function declinesSchoolConsult('), html.indexOf('async function readChatStream('));

async function chat({text = '你不能帮我做推荐吗？', tool = null, support = false, reply = '可以，我们先结合你刚才提到的需要，一起梳理选择。'} = {}) {
  const state = {controller:new AbortController(), messages: [], fields: [], draft: text, screen: 'home'};
  const visible = [];
  const context = vm.createContext({
    state, studio:{visit(){}}, serviceReady: true, modelReady: true, supportCards: {},
    AbortController, autoSaveChats:false, recordChatTurn(){},
    TextDecoder, TextEncoder, Error, JSON, Array,
    handleDirectService: async () => {throw new Error('Chat must not use keyword routing');},
    message: (who, text, schoolConsult = false) => state.messages.push({who, text, schoolConsult}) - 1,
    // Keep the previous replacement helper in the harness to detect the original bug.
    replyWithSchoolConsult: () => state.messages.push({who: '助手', text: '固定预约话术', schoolConsult: true}),
    render: () => {if(state.pending && state.hotlineNotice)visible.push('support');},
    document: {querySelector: selector => selector === '#streamReply'
      ? {set textContent(value) {visible.push(value);}}
      : {scrollHeight: 200, scrollTop: 100, clientHeight: 100}},
    fetch: async () => {
      const frames = [
        ...(support ? [{type: 'support'}] : []),
        {type: 'delta', text: reply.slice(0, 8)},
        {type: 'delta', text: reply.slice(8)},
        {type: 'final', result: {reply, tool, guidance: [], hotline: support}},
      ];
      const bytes = new TextEncoder().encode(frames.map(f => JSON.stringify(f)).join('\n') + '\n');
      return {ok: true, body: new ReadableStream({start(controller) {
        // Split across NDJSON frames and multibyte Chinese characters.
        for (let i = 0; i < bytes.length; i += 11) controller.enqueue(bytes.slice(i, i + 11));
        controller.close();
      }})};
    },
  });
  vm.runInContext(decline + handlers, context);
  await context.sendToModel(text);
  assert.ok(Number.isSafeInteger(state.messages[0].sentAt));
  assert.equal(state.error, '');
  assert.equal(visible.at(-1), reply, 'streamed text must be shown');
  assert.equal(state.messages.at(-1).text, reply, 'final render must retain the generated reply');
  assert.equal(state.messages.length, 2);
  assert.equal(state.pending, false);
  assert.equal(visible.includes('support'), support);
  assert.equal(state.hotlineNotice, support);
  return state;
}

test('support option appears before the model reply for reported speech only when requested', async () => {
  await chat({text:'朋友说“我不想活了”，我怎么帮他？', support:true, reply:'听起来你很担心朋友。'});
  await chat({text:'我没有伤害自己的想法，只是很累'});
});

test('slots action adds an entry without replacing streamed reply', async () => {
  const state = await chat({tool: {kind: 'slots'}});
  assert.equal(state.messages.at(-1).schoolConsult, true);
  assert.equal(state.tool, null);
});
test('ordinary chat retains generated reply without booking entry', async () => {
  const state = await chat();
  assert.equal(state.messages.at(-1).schoolConsult, false);
});
test('declining booking retains the reply and suppresses the entry', async () => {
  const state = await chat({text: '暂不预约，先继续聊聊', tool: {kind: 'slots'}});
  assert.equal(state.messages.at(-1).schoolConsult, false);
  assert.equal(state.tool, null);
});
test('school directory result also preserves text and adds the entry', async () => {
  const state = await chat({tool: {kind: 'school_consultation'}, reply: '这是已整理的校方资料快照，当前余量请到官网确认。'});
  assert.equal(state.messages.at(-1).schoolConsult, true);
  assert.equal(state.tool, null);
});

for (const text of ['我想找一位擅长解决学业焦虑的老师，有没有什么推荐？',
  '那下周四她有号吗？', '我想预约功能室', '想报名团辅活动']) {
  test(`typed message reaches model stream: ${text}`, async () => {
    await chat({text});
  });
}
