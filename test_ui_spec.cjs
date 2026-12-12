const test = require('node:test');
const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const path = require('node:path');
const read = file => readFileSync(path.join(__dirname, file), 'utf8');
const spec = read('docs/交我心-UI设计需求文档.md');
const rows = [...spec.matchAll(/`--([a-z-]+)` \| (#[A-F0-9]{6}) \/ (#[A-F0-9]{6}) \| (.+)/g)];
const palette = new Map(rows.map(([,name,light,dark,note]) => [name,{light,dark,note}]));
const core = ['paper','white','ink','muted','teal','on-accent','soft','line'];
const files = ['心理中心智能体交互原型.html', 'web/style.css'];

function normalize(color) {
  if (color === 'white') return '#FFFFFF';
  return (color.length === 4 ? color.replace(/[a-f0-9]/gi, '$&$&') : color).toUpperCase();
}

function themes(file) {
  const css = read(file).split(/@media\s*\(prefers-contrast:\s*more\)/)[0];
  const [light,dark] = css.split(/@media\s*\(prefers-color-scheme:\s*dark\)/);
  assert.ok(dark, file+' dark theme');
  const variables = source => new Map([...source.matchAll(/--([a-z-]+)\s*:\s*([^;}]+)/g)]
    .map(([,name,value]) => [name,value.trim()]));
  return {light:variables(light),dark:variables(dark)};
}

test('core colors match both CSS themes and proposed colors match where implemented', () => {
  assert.equal(palette.size,rows.length,'duplicate palette entry');
  for (const name of [...core,'control-border']) assert.ok(palette.has(name),'missing --'+name);
  assert.match(spec,/--focus-ring[^\n。]*--teal/);
  for (const file of files) {
    const css = themes(file);
    for (const [name,colors] of palette) {
      if (!core.includes(name) && !css.light.has(name) && !css.dark.has(name)) continue;
      for (const theme of ['light','dark']) {
        const actual = css[theme].get(name);
        assert.equal(actual && normalize(actual),colors[theme],file+' '+theme+' --'+name);
      }
    }
    if (css.light.has('focus-ring') || css.dark.has('focus-ring')) {
      // A single root alias inherits the dark theme's --teal override.
      const light = css.light.get('focus-ring');
      const dark = css.dark.get('focus-ring') ?? light;
      for (const value of [light,dark]) assert.match(value,/^var\(\s*--teal\s*\)$/,file+' --focus-ring');
    }
  }
});

function luminance(hex) {
  return hex.slice(1).match(/../g).map(byte => parseInt(byte,16)/255)
    .map(c => c<=0.04045 ? c/12.92 : ((c+0.055)/1.055)**2.4)
    .reduce((sum,c,i) => sum+c*[0.2126,0.7152,0.0722][i],0);
}

function contrast(a,b) {
  const pair = [a,b].map(luminance);
  return (Math.max(...pair)+0.05)/(Math.min(...pair)+0.05);
}

test('documented text and proposed control border ratios are accurate', () => {
  for (const role of ['ink','muted','teal','on-accent','control-border']) {
    const foreground = palette.get(role);
    const background = palette.get(role==='on-accent'?'teal':'white');
    const ratios = ['light','dark'].map(theme => {
      const ratio = contrast(foreground[theme],background[theme]);
      assert.ok(ratio >= (role==='control-border'?3:4.5),role+' '+theme);
      return ratio.toFixed(2)+'∶1';
    });
    assert.ok(foreground.note.includes(ratios.join(' / ')),role);
  }
});

test('text and proposed control boundaries meet contrast targets on surfaces and sky stops', () => {
  const thresholds = {ink:4.5,muted:4.5,teal:4.5,'control-border':3,'focus-ring':3};
  for (const file of files) {
    for (const [theme,css] of Object.entries(themes(file))) {
      const sky = css.get('sky');
      assert.match(sky,/^linear-gradient\(/,file+' '+theme+' --sky');
      const stops = sky.match(/#(?:[a-f0-9]{6}|[a-f0-9]{3})\b/gi) || [];
      assert.ok(stops.length>=2,file+' '+theme+' --sky stops');
      assert.equal(stops.length,sky.split(',').length-1,file+' '+theme+' unsupported --sky stop');
      const backgrounds = ['white','paper','soft'].map(name => css.get(name)).concat(stops);
      for (const background of backgrounds) {
        for (const [role,minimum] of Object.entries(thresholds)) {
          const foreground = palette.get(role==='focus-ring'?'teal':role)[theme];
          const ratio = contrast(foreground,normalize(background));
          assert.ok(ratio >= minimum,file+' '+theme+' --'+role+' on '+background+': '+ratio);
        }
      }
    }
  }
});

test('UI review has traceable cases and locally available illustrations', () => {
  const ids = [...spec.matchAll(/^\| (UI-\d+)　(T-\d+)/gm)].map(m=>m[1]);
  assert.deepEqual(ids.sort(), Array.from({length:28}, (_,i)=>'UI-'+String(i+1).padStart(2,'0')));
  const images = [...spec.matchAll(/!\[([^\]]+)\]\((ui\/[^)]+)\)/g)];
  assert.equal(images.length,3);
  for (const [,caption,file] of images) {
    assert.ok(caption.startsWith('图 '));
    assert.ok(readFileSync(path.join(__dirname,'docs',file)).length>1000);
  }
});

test('priority items retain their IDs, evidence and linked SRS cases', () => {
  const required = {
    'UI-01':[1,8,18], 'UI-05':[2,3,4,18,19], 'UI-06':[7,12,13,14,29], 'UI-20':[8,14,22]
  };
  for (const section of spec.split(/^## /m)) {
    const heading = section.split('\n')[0];
    const ids = [];
    for (const line of section.split('\n').filter(line => line.startsWith('| UI-'))) {
      const cells = line.split('|').slice(1,-1).map(s=>s.trim());
      assert.equal(cells.length,3);
      const [id, cases] = cells[0].split('　');
      assert.match(cases,/^T-\d{2}(、T-\d{2})*$/);
      const linked = cases.split('、').map(c => Number(c.slice(2)));
      assert.ok(linked.every(n => n>=1 && n<=29),id);
      for (const n of required[id] || []) assert.ok(linked.includes(n),id+' missing case '+n);
      assert.ok(cells[1] && cells[2]);
      if (heading.includes('（P0）')) assert.match(cells[1],/^(实测|代码|风险|评审)。/);
      ids.push(Number(id.slice(3)));
    }
    if (heading.startsWith('7　')) {
      assert.match(heading,/（P0）/);
      assert.deepEqual(ids,[8,9,10,11,12,13,14,22,23,24,25,26,27,28]);
    }
    if (heading.startsWith('8　')) {
      assert.match(heading,/（P1）/);
      assert.deepEqual(ids,[15,16,17,18,19,20,21]);
    }
  }
});

test('warm notice text and borders contrast with the dedicated notice surface', () => {
  const colors = new Map([...spec.matchAll(/`--notice-(bg|text|border)` (#[A-F0-9]{6}) \/ (#[A-F0-9]{6})/g)]
    .map(([,role,light,dark]) => [role,{light,dark}]));
  const full = themes(files[0]);
  for (const role of ['bg','text','border']) {
    assert.ok(colors.has(role),role);
    const key = 'notice-'+role;
    if (full.light.has(key) || full.dark.has(key)) {
      for (const theme of ['light','dark']) {
        assert.equal(normalize(full[theme].get(key)),colors.get(role)[theme],key);
      }
    }
  }
  for (const [role,min] of [['text',4.5],['border',3]]) {
    const ratios = ['light','dark'].map(theme => {
      const bg = colors.get('bg')[theme];
      assert.notEqual(bg,palette.get('soft')[theme]);
      const ratio = contrast(colors.get(role)[theme],bg);
      assert.ok(ratio>=min,theme+' '+role);
      return ratio.toFixed(2)+'∶1';
    });
    assert.ok(spec.includes(ratios.join(' / ')),role);
  }
});

test('student handoff labels communicate local storage without implying a school queue', () => {
  const notice = spec.split('\n').find(line => line.startsWith('**提示层次（UI-28）'));
  assert.match(notice,/人工协助意向.*「仅本页保存」.*「未向学校提交」/);
  assert.doesNotMatch(notice,/「等待中」/);
});
