const test = require('node:test');
const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const path = require('node:path');
const read = file => readFileSync(path.join(__dirname, file), 'utf8');
const spec = read('docs/交我心-UI设计需求文档.md');
const rows = [...spec.matchAll(/`--([a-z-]+)` \| (#[A-F0-9]{6}) \/ (#[A-F0-9]{6}) \| (.+)/g)];

function normalize(color) {
  if (color === 'white') return '#FFFFFF';
  return (color.length === 4 ? color.replace(/[a-f0-9]/gi, '$&$&') : color).toUpperCase();
}

test('UI palettes match both light and dark themes', () => {
  assert.equal(new Set(rows.map(row => row[1])).size, 8);
  for (const file of ['心理中心智能体交互原型.html', 'web/style.css']) {
    const css = read(file).split('@media(prefers-contrast:more)')[0];
    for (const [, name, light, dark] of rows) {
      const values = [...css.matchAll(new RegExp('--'+name+': *([^;]+);', 'g'))];
      assert.deepEqual(values.map(m => normalize(m[1])), [light,dark], file+' --'+name);
    }
  }
});

function luminance(hex) {
  return hex.slice(1).match(/../g).map(byte => parseInt(byte,16)/255)
    .map(c => c<=0.04045 ? c/12.92 : ((c+0.055)/1.055)**2.4)
    .reduce((sum,c,i) => sum+c*[0.2126,0.7152,0.0722][i],0);
}

test('documented foreground pairs meet 4.5 and have correct ratios', () => {
  const colors = new Map(rows.map(row => [row[1],row]));
  for (const role of ['ink','muted','teal','on-accent']) {
    const row = colors.get(role);
    const background = colors.get(role==='on-accent'?'teal':'white');
    const ratios = [2,3].map(i=>{
      const pair = [row[i],background[i]].map(luminance);
      const ratio = (Math.max(...pair)+0.05)/(Math.min(...pair)+0.05);
      assert.ok(ratio>=4.5);
      return ratio.toFixed(2)+'∶1';
    });
    assert.ok(row[4].includes(ratios.join(' / ')),role);
  }
});

test('UI review has traceable cases and locally available illustrations', () => {
  const ids = [...spec.matchAll(/^\| (UI-\d+)　(T-\d+)/gm)].map(m=>m[1]);
  assert.deepEqual(ids, Array.from({length:7}, (_,i)=>'UI-0'+(i+1)));
  const images = [...spec.matchAll(/!\[([^\]]+)\]\((ui\/[^)]+)\)/g)];
  assert.equal(images.length,3);
  for (const [,caption,file] of images) {
    assert.ok(caption.startsWith('图 '));
    assert.ok(readFileSync(path.join(__dirname,'docs',file)).length>1000);
  }
});
