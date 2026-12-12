const form = document.querySelector('#ask');
const question = document.querySelector('#question');
const result = document.querySelector('#result');
const buttons = document.querySelectorAll('button');

document.querySelector('.chips').addEventListener('click', event => {
  if (event.target.tagName !== 'BUTTON') return;
  question.value = event.target.textContent;
  form.requestSubmit();
});

form.addEventListener('submit', async event => {
  event.preventDefault();
  const text = question.value.trim();
  if (!text) { question.focus(); return; }
  buttons.forEach(button => { button.disabled = true; });
  result.textContent = '正在查找校方说明…';
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 10000);
  try {
    const response = await fetch('api/guide', {
      method: 'POST', headers: {'Content-Type': 'application/json'},
      signal: controller.signal, body: JSON.stringify({question: text})
    });
    if (!response.ok) throw new Error('unavailable');
    const data = await response.json();
    const heading = document.createElement('h3');
    heading.textContent = text;
    const body = document.createElement('p');
    body.textContent = data.answer;
    result.replaceChildren(heading, body);
    for (const source of data.sources) {
      const link = document.createElement('a');
      link.href = source.url;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      link.textContent = source.title + ' ↗';
      result.append(link);
    }
  } catch {
    result.textContent = '暂时无法读取指南。你仍可以打开「交我办」，搜索“心理咨询”。';
  } finally {
    clearTimeout(timeout);
    buttons.forEach(button => { button.disabled = false; });
  }
});
