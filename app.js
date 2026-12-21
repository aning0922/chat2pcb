import pcb from './panel.js';
const images = {};
const sources = {
  sheet: 'panel-schematic.png',
  native: 'panel-pcb.png',
  logo: 'chat2pcb-dark.svg',
  studio: 'panel-assembly.webp',
};
const W = 1200,
  H = 672,
  stops = [0, 2.5, 5.5, 8, 12.5, 15, 18];
let zh = false,
  ink = '#f2f8fa',
  teal = '#58ebc6',
  gold = '#ffc373',
  mute = '#a8c1cd',
  hint = '#74939e',
  dark = '#07131c';
const tr = (en, cn) => (zh ? cn : en),
  frame = document.getElementById('frame'),
  g = frame.getContext('2d', { alpha: false });
const lim = (t) => Math.max(0, Math.min(1, t)),
  up = (t) => {
    t = lim(t);
    return t * t * (3 - 2 * t);
  },
  fade = (t) => 1 - (1 - lim(t)) ** 3;
const layer = (alpha, fn) => {
  if (alpha <= 0) return;
  g.save();
  g.globalAlpha *= Math.min(1, alpha);
  fn();
  g.restore();
};
const box = (x, y, w, h, r, fill, line, sw = 1) => {
  g.beginPath();
  g.roundRect(x, y, w, h, r);
  if (fill) {
    g.fillStyle = fill;
    g.fill();
  }
  if (line) {
    g.lineWidth = sw;
    g.strokeStyle = line;
    g.stroke();
  }
};
function path(ps, col, width = 1, ds = []) {
  g.lineWidth = width;
  g.lineJoin = 'round';
  g.lineCap = 'round';
  g.strokeStyle = col;
  g.beginPath();
  g.setLineDash(ds);
  ps.forEach(([x, y], i) => (i ? g.lineTo(x, y) : g.moveTo(x, y)));
  g.stroke();
  g.setLineDash([]);
}
function line(x, y, u, v, col, width = 1, ds = []) {
  path(
    [
      [x, y],
      [u, v],
    ],
    col,
    width,
    ds,
  );
}
const dot = (x, y, r, c, edge, w = 1) => {
  g.beginPath();
  g.arc(x, y, r, 0, Math.PI * 2);
  if (c) {
    g.fillStyle = c;
    g.fill();
  }
  if (edge) {
    g.strokeStyle = edge;
    g.lineWidth = w;
    g.stroke();
  }
};
function text(s, x, y, z = 26, color = ink, weight = 500, font = 'Inter', align = 'left', spacing = 0) {
  g.font = weight + ' ' + z + 'px ' + font + ', "PingFang SC",sans-serif';
  g.textAlign = align;
  g.textBaseline = 'middle';
  g.fillStyle = color;
  g.letterSpacing = spacing + 'px';
  g.fillText(s, x, y);
  g.letterSpacing = '0px';
}
function label(s, x, y, z = 19, color = teal, align = 'left') {
  text(s, x, y, z, color, 500, 'Plex', align);
}
function tick(x, y) {
  dot(x, y, 13, '#18433f');
  path(
    [
      [x - 5, y],
      [x - 1, y + 4],
      [x + 6, y - 4],
    ],
    teal,
    2.7,
  );
}
const stage = (t) =>
  Math.max(
    0,
    Math.min(
      5,
      stops.findLastIndex((s) => s <= t),
    ),
  );
const steps = () =>
  tr(
    ['Brief', 'Schematic', 'Placement', 'Routing', 'Checks', 'Files'],
    ['需求', '原理图', '布局', '布线', '复核', '打样文件'],
  );
function shell(t, i) {
  g.fillStyle = dark;
  g.fillRect(0, 0, W, H);
  const a = g.createRadialGradient(870, 290, 10, 850, 305, 590);
  a.addColorStop(0, '#0e3438');
  a.addColorStop(1, dark);
  g.fillStyle = a;
  g.fillRect(0, 0, W, H);
  for (let xx = 461; xx < 1180; xx += 22)
    for (let yy = 95; yy <= 570; yy += 22) dot(xx, yy, 1, '#6aaea838');
  g.drawImage(images.logo, 44, 23, 188, 40);
  label('ATtiny404   /   60 × 46 mm   /   3.3 V', 1152, 45, 20, mute, 'right');
  line(49, 80, 1151, 80, '#2b404b', 1.3);
  steps().forEach((name, n) => {
    let x = 49 + 186 * n,
      f = lim((t - stops[n]) / (stops[n + 1] - stops[n]));
    line(x, 592, x + 171, 592, n < i ? '#297a71' : '#29434e', 3);
    if (f > 0 && i === n) line(x, 592, x + 171 * f, 592, teal, 3);
    label('0' + (n + 1), x, 628, 19, n === i ? teal : hint);
    text(name, x + 36, 628, 22, n === i ? ink : mute, n === i ? 670 : 500);
  });
}
function info(n, dt) {
  const [heading, copy, stat] = [
    [
      tr(['A sensor', 'and a display.'], ['接一个传感器', '和一块屏。']),
      tr(
        ['Put I²C along the top edge', 'and SPI at the bottom.'],
        ['上边留 I²C 传感器接口，', '下边接 SPI 显示屏。'],
      ),
      '60 × 46 mm   /   3.3 V',
    ],
    [
      tr(['Find the', 'display clock.'], ['找到屏幕', '时钟信号。']),
      tr(
        ['SCK links the controller', 'to the display header.'],
        ['核对原理图里的 SCK，', '从主控连到屏幕接口。'],
      ),
      'U1.13  →  J4.2',
    ],
    [
      tr(['Place the', 'connectors.'], ['接口贴边，', '摆好主控。']),
      tr(
        ['Power goes on the left.', 'UART and key go right.'],
        ['左边供电，右边接串口和按键。', '再看主控和阻容的位置。'],
      ),
      tr(['18 parts', '17 nets'].join('   /   '), '18 个器件   /   17 条网络'),
    ],
    [
      tr(['Follow the', 'clock trace.'], ['屏幕时钟线', '怎样换层？']),
      tr(
        ['One via takes SCK from', 'the top to the bottom.'],
        ['从 U1 的 13 脚出发，', '经过一个过孔到达 J4 的 2 脚。'],
      ),
      '15.62 mm   /   ' + tr('1 via', '1 个过孔'),
    ],
    [
      tr(['Reopen', 'and check.'], ['重开工程，', '逐项核对。']),
      [],
      tr('Software checks only', '仅为软件复核结果'),
    ],
    [
      tr(['Keep editing', 'in JLCEDA Pro.'], ['继续编辑，', '再决定打样。']),
      [],
      tr('Review before ordering', '打样前仍需人工确认'),
    ],
  ][n];
  const x = 49;
  label(
    '0' +
      (n + 1) +
      '   /   ' +
      tr(
        ['DESIGN BRIEF', 'SCHEMATIC', 'PLACEMENT', 'ROUTING', 'VERIFICATION', 'OUTPUTS'],
        ['设计需求', '原理图', '器件摆放', '实际走线', '重开复核', '工程和打样资料'],
      )[n],
    x,
    140,
    21,
  );
  heading.forEach((h, k) =>
    text(h, x - 2, 216 + k * 61, zh ? 50 : 55, k ? teal : ink, 700, 'Space', 'left', zh ? -1 : -2.2),
  );
  if (n < 4) {
    copy.forEach((h, k) => text(h, x, 363 + 39 * k, zh ? 24 : 26, mute, 460));
    label(stat, x, 479, 25, gold);
    if (n === 3) {
      line(x, 531, x + 30, 531, teal, 5);
      text(tr('Top', '顶层'), x + 44, 531, 22, ink);
      line(x + 139, 531, x + 169, 531, gold, 5);
      text(tr('Bottom', '底层'), x + 183, 531, 22, ink);
    }
  } else {
    const notes =
      n === 4
        ? tr(
            ['58 / 58 pins matched', '0 unrouted connections', '0 strict DRC errors'],
            ['58 个引脚全部匹配', '待连为 0', '严格 DRC 错误为 0'],
          )
        : tr(
            ['Editable .eprj2 project', 'Gerbers and NC drills', 'BOM and pick-and-place'],
            ['可编辑的 .eprj2 工程', 'Gerber 和 NC 钻孔文件', 'BOM 和贴片坐标'],
          );
    notes.forEach((h, k) =>
      layer(fade((dt - k * 0.22) / 0.31), () => {
        tick(x + 13, 346 + k * 49);
        text(h, x + 44, 346 + k * 49, 25, ink, 500);
      }),
    );
    label(stat, x, 526, 20, gold);
  }
}
const map = { x: 552, y: 126, s: 9.28 };

function local(fn) {
  g.save();
  g.translate(map.x, map.y);
  g.scale(map.s, map.s);
  fn();
  g.restore();
}
function brief(t) {
  local(() => {
    box(0, 0, 60, 46, 0.3, '#0c2930', '#59dcbe', 0.22);
    for (let x = 5; x < 60; x += 5) line(x, 0, x, 46, '#21434a', 0.075);
    for (let y = 5; y < 46; y += 5) line(0, y, 60, y, '#21434a', 0.075);
    for (let [x, y] of [
      [0, 0],
      [0, 46],
      [60, 46],
      [60, 0],
    ]) {
      line(x - 1, y, x + 1, y, teal, 0.16);
      line(x, y - 1, x, y + 1, teal, 0.16);
    }
  });
  const x = map.x,
    y = map.y,
    w = 60 * map.s,
    h = 46 * map.s;
  line(x - 29, y, x - 29, y + h, '#8fbab8', 1.5);
  line(x - 37, y, x - 21, y, mute, 1.5);
  line(x - 37, y + h, x - 21, y + h, mute, 1.5);
  g.save();
  g.translate(x - 30, y + h / 2);
  g.rotate(-Math.PI / 2);
  box(-55, -15, 110, 30, 3, '#0b2229');
  label('46 mm', 0, 0, 23, ink, 'center');
  g.restore();
  line(x, y - 22, x + w, y - 22, mute, 1.5);
  line(x, y - 29, x, y - 14, mute, 1.5);
  line(x + w, y - 29, x + w, y - 14, mute, 1.5);
  box(x + w / 2 - 55, y - 39, 110, 32, 3, '#0b252c');
  label('60 mm', x + w / 2, y - 21, 22, ink, 'center');
  const labels = [
    ['J3', 'I²C', 153, 72],
    ['J4', 'SPI', 153, 358],
    ['J1', '3.3 V', 96, 296],
    ['J2', 'UART', 466, 240],
  ];
  labels.forEach(([ref, name, lx, ly], j) =>
    layer(fade((t - 0.08 - j * 0.22) / 0.32), () => {
      const c = pcb.parts.find((c) => c.ref === ref);
      const ax = x + c.x * map.s,
        ay = y + c.y * map.s;
      let col = j === 1 ? gold : teal;
      const ex = j < 2 ? ax : lx + x + (j === 2 ? -48 : 41),
        ey = j < 2 ? ly + y + (j === 0 ? -17 : 17) : ay;
      line(ex, ey, ax, ay, col, 2);
      dot(ax, ay, 5, col);
      text(name, j < 2 ? ax : lx + x, j < 2 ? ly + y : ay, 24, col, 670, 'Plex', 'center');
    }),
  );
  text('ATtiny404', x + w / 2, y + h / 2 - 13, 44, ink, 680, 'Space', 'center', -1.3);
  label(tr('2 LAYERS', '双层板'), x + w / 2, y + h / 2 + 33, 20, mute, 'center');
}
function schematic(t) {
  // All coordinates below refer to the unmodified 2000 × 1426 editor export.
  const x = 501,
    y = 110,
    w = 655,
    h = 454;
  g.save();
  box(x, y, w, h, 10, '#fffcf8');
  g.clip();
  const a = up((t - 0.22) / 0.64),
    scale = 0.328 + 0.279 * a;
  const sx = x + w / 2 - (1000 + 110 * a) * scale,
    sy = y + h / 2 - (713 - 122 * a) * scale;
  g.drawImage(images.sheet, sx, sy, 2000 * scale, 1426 * scale);
  const to = (x, y) => [sx + x * scale, sy + y * scale];
  layer(up((t - 0.8) / 0.25), () => {
    for (const [i, j, k, l] of [
      [1229, 359, 1371, 375],
      [912, 818, 1062, 834],
    ]) {
      const [px, py] = to(i - 3, j - 2);
      box(px, py, (k - i + 6) * scale, (l - j + 4) * scale, 3, '#f9b53b48', '#db7805', 2.6);
    }
    const [a, b] = to(1375, 367),
      [c, d] = to(905, 826);
    box(a + 8, b - 17, 100, 34, 6, '#163847');
    label('U1.13', a + 58, b, 21, '#fff', 'center');
    box(c - 94, d - 17, 84, 34, 6, '#163847');
    label('J4.2', c - 52, d, 21, '#fff', 'center');
  });
  g.restore();
}
function layout(t, route) {
  const zoom = route ? up((t - 1.18) / 0.72) : 0;
  const sc = map.s + zoom * 9.45;
  const xx = 30 - zoom * 10,
    yy = 23 + zoom * 11.35;
  const cx = 824,
    cy = 335;
  const xy = (x, y) => [cx + sc * (x - xx), cy + sc * (y - yy)];
  g.save();
  box(474, 91, 693, 480, 5);
  g.clip();
  g.save();
  g.translate(cx, cy);
  g.scale(sc, sc);
  g.translate(-xx, -yy);
  box(0, 0, 60, 46, 0.25, '#0b2c33', '#40bba7', 0.2);
  for (let x = 2; x < 60; x += 2) for (let y = 2; y < 46; y += 2) dot(x, y, 0.06, '#366065');
  const active = route ? up((t - 1.35) / 0.62) : 0;
  if (route) {
    layer(1 - 0.7 * active, () => {
      const sorted = [
        'VDD',
        'GND',
        'UPDI',
        'RX',
        'TX',
        'SCL',
        'SDA',
        'DC',
        'CS_N',
        'MISO',
        'MOSI',
        'GATE',
        'LEDK',
        'LEDA',
        'KEY',
        'CTRL',
        'SCK',
      ];
      for (const l of pcb.lines) {
        const f = fade((t - sorted.indexOf(l.net) * 0.048) / 0.38);
        if (f > 0)
          line(l.x, l.y, l.x + (l.u - l.x) * f, l.y + (l.v - l.y) * f, l.layer === 1 ? teal : gold, l.w);
      }
      for (const v of pcb.vias)
        if (t > sorted.indexOf(v.net) * 0.048 + 0.2) dot(v.x, v.y, v.w / 2, '#15252e', gold, 0.14);
    });
  }
  const order = [
    'J3',
    'J4',
    'J1',
    'J2',
    'J5',
    'J6',
    'J7',
    'U1',
    'C1',
    'C2',
    'R1',
    'R2',
    'R3',
    'R4',
    'R5',
    'R6',
    'R7',
    'Q1',
  ];
  for (const c of pcb.parts)
    layer(route ? 1 : fade((t - 0.06 * order.indexOf(c.ref)) / 0.32), () => {
      const isH = c.ref[0] === 'J',
        isU = c.ref === 'U1';
      g.save();
      g.translate(c.x, c.y);
      g.rotate((-c.rot * Math.PI) / 180);
      if (isH) {
        const len = c.pads.length * 2.54;
        box(-len / 2, -1.27, len, 2.54, 0.15, '#091921', '#accece', 0.085);
      } else if (isU) box(-4.34, -1.95, 8.68, 3.9, 0.27, '#0a111b', '#718993', 0.12);
      else if (c.ref === 'Q1') box(-1.44, -0.7, 2.88, 1.4, 0.12, '#0a111b', '#587784', 0.07);
      else
        box(-0.76, -0.39, 1.52, 0.78, 0.06, c.ref[0] === 'C' ? '#b48561' : '#16202c', '#628489', 0.06);
      g.restore();
      for (const p of c.pads) {
        g.save();
        g.translate(p.x, p.y);
        g.rotate((-p.rot * Math.PI) / 180);
        const radius = p.shape === 'RECT' ? 0.03 : Math.min(p.w, p.h) * 0.5;
        box(
          -p.w / 2,
          -p.h / 2,
          p.w,
          p.h,
          radius,
          isH ? '#f4cc82' : p.net === 'SCK' ? '#fffacb' : '#b4cdda',
        );
        if (p.hole) dot(0, 0, p.hole / 2, '#061320');
        g.restore();
      }
      if (isU) {
        g.save();
        g.translate(c.x, c.y);
        g.rotate(-Math.PI / 2);
        text('U1', 0, 0, 1.68, ink, 620, 'Plex', 'center');
        g.restore();
      }
    });
  if (route && t > 1.9) {
    const steps = [0, 0.135, 0.28, 0.46, 1.08, 1.46];
    for (let [idx, l] of pcb.trace.entries()) {
      const f = lim((t - 1.9 - steps[idx]) / (steps[idx + 1] - steps[idx]));
      if (f <= 0) continue;
      const col = l.layer === 1 ? teal : gold;
      line(l.x, l.y, l.x + (l.u - l.x) * f, l.y + (l.v - l.y) * f, col + '4c', 0.92);
      line(l.x, l.y, l.x + (l.u - l.x) * f, l.y + (l.v - l.y) * f, col, 0.32);
    }
    if (t > 2.34) {
      const l = pcb.trace[3];
      dot(l.x, l.y, 0.43, '#091720', ink, 0.17);
    }
  }
  g.restore();
  if (route) {
    const from = pcb.trace[0],
      to = pcb.trace.at(-1),
      via = pcb.trace[3];
    for (const [point, time, name, dx, dy, color] of [
      [[from.x, from.y], 1.85, 'U1.13', 171, -27, teal],
      [[via.x, via.y], 2.34, tr('Via', '过孔'), -145, -32, ink],
      [[to.u, to.v], 3.28, 'J4.2', -85, -60, gold],
    ]) {
      layer(up((t - time) / 0.2), () => {
        const [x, y] = xy(...point);
        dot(x, y, 13, null, color, 2);
        path(
          [
            [x + Math.sign(dx) * 10, y - 8],
            [x + Math.sign(dx) * 38, y + dy],
            [x + dx, y + dy],
          ],
          color,
          1.7,
        );
        box(x + dx - 49, y + dy - 18, 98, 36, 6, '#0b1d26', color, 1.3);
        label(name, x + dx, y + dy, 22, color, 'center');
      });
    }
  } else {
    for (const [ref, dx, dy, s] of [
      ['J3', 0, 46, 'I²C'],
      ['J4', 0, -45, 'SPI'],
      ['J2', -66, 0, 'UART'],
      ['J1', 79, 0, '3.3 V'],
    ]) {
      const c = pcb.parts.find((a) => a.ref === ref),
        [x, y] = xy(c.x, c.y);
      layer(fade((t - 0.78) / 0.38), () => label(s, x + dx, y + dy, 20, mute, 'center'));
    }
  }
  g.restore();
}
function inspect(t) {
  const w = 596,
    x = 525,
    h = 458,
    y = 105;
  g.save();
  box(x, y, w, h, 5);
  g.clip();
  g.drawImage(images.native, 40, 155, 1135, 868, x, y, w, h);
  const py = y + h * lim(t / 0.99);
  if (t < 1.05) {
    g.fillStyle = '#091828ad';
    g.fillRect(x, py, w, h + y - py);
    line(x, py, x + w, py, teal, 2);
  }
  g.restore();
}
function files(t) {
  const w = 658 + 26 * fade(t / 0.8);
  g.save();
  g.shadowColor = '#0009';
  g.shadowOffsetY = 22;
  g.shadowBlur = 26;
  g.drawImage(images.studio, 827 - w / 2, 298 - w * 0.375, w, w * 0.75);
  g.restore();
  label(tr('ASSEMBLY RENDER', '装配示意图'), 824, 538, 19, mute, 'center');
}
function draw(sec) {
  let t = Math.max(0, Math.min(sec, 17.9999)),
    i = stage(t),
    u = t - stops[i];
  g.save();
  g.setTransform(frame.width / W, 0, 0, frame.height / H, 0, 0);
  shell(t, i);
  layer((i === 0 ? 1 : fade(u / 0.21)) * (1 - up((t - stops[i + 1] + 0.14) / 0.14)), () => {
    g.translate(0, i === 0 ? 0 : 12 * (1 - fade(u / 0.28)));
    info(i, u);
  });
  let opacity = i === 3 || i === 0 ? 1 : fade(u / 0.24);
  if (i !== 2) opacity *= 1 - up((t - stops[i + 1] + 0.17) / 0.17);
  layer(opacity, () =>
    [brief, schematic, (t) => layout(t, false), (t) => layout(t, true), inspect, files][i](u),
  );
  g.restore();
}

function start() {
  const $ = (id) => document.getElementById(id);
  zh = new URLSearchParams(location.search).get('lang') === 'zh';
  let t = 0,
    running = false,
    zero = 0,
    timer,
    selected = -1;
  const marks = [1.93, 4.3, 7.28, 11.9, 14.4, 17.01];
  const allPads = pcb.parts.flatMap((c) => c.pads.map((p) => ({ ...p, name: c.ref + '.' + p.id })));
  const nets = [
    'SCK',
    'SDA',
    'SCL',
    ...Array.from(new Set(allPads.map((p) => p.net)))
      .sort()
      .filter((n) => !['SCK', 'SDA', 'SCL'].includes(n)),
  ];
  for (const name of nets) $('net').add(new Option(name, name));
  const board = $('board'),
    b = board.getContext('2d');
  const point = (x, y) => [x * 21 + 30, y * 21 + 35];
  function inspectNet() {
    const n = $('net').value,
      lines = pcb.lines.filter((l) => l.net === n),
      vias = pcb.vias.filter((v) => v.net === n),
      pins = allPads
        .filter((p) => p.net === n)
        .sort((a, b) => Number(b.name.startsWith('U1')) - Number(a.name.startsWith('U1')));
    const dist = lines.reduce((s, l) => s + Math.hypot(l.x - l.u, l.y - l.v), 0);
    b.setTransform(1, 0, 0, 1, 0, 0);
    b.fillStyle = '#071a23';
    b.fillRect(0, 0, 1320, 1036);
    b.strokeStyle = '#31655e';
    b.lineWidth = 3;
    b.strokeRect(30, 35, 1260, 966);
    b.lineJoin = b.lineCap = 'round';
    for (const sel of [false, true]) {
      for (const l of pcb.lines.filter((l) => (l.net === n) === sel)) {
        b.lineWidth = sel ? 8 : 4;
        b.strokeStyle = sel ? (l.layer === 1 ? teal : gold) : '#28424c';
        b.beginPath();
        b.moveTo(...point(l.x, l.y));
        b.lineTo(...point(l.u, l.v));
        b.stroke();
      }
      for (const v of pcb.vias.filter((v) => (v.net === n) === sel)) {
        b.fillStyle = '#07131c';
        b.strokeStyle = sel ? ink : '#406268';
        b.beginPath();
        b.arc(...point(v.x, v.y), sel ? 12 : 6, 0, 2 * Math.PI);
        b.lineWidth = sel ? 5 : 3;
        b.fill();
        b.stroke();
      }
      for (const p of allPads.filter((p) => (p.net === n) === sel)) {
        b.save();
        b.translate(...point(p.x, p.y));
        b.rotate((-p.rot * Math.PI) / 180);
        b.fillStyle = sel ? '#eefcf9' : '#50717b';
        b.beginPath();
        b.roundRect(
          -10.5 * p.w,
          -10.5 * p.h,
          p.w * 21,
          p.h * 21,
          p.shape === 'RECT' ? 1 : Math.min(p.w, p.h) * 10.5,
        );
        b.fill();
        if (p.hole) {
          b.fillStyle = '#07131c';
          b.beginPath();
          b.arc(0, 0, p.hole * 10.5, 0, Math.PI * 2);
          b.fill();
        }
        b.restore();
      }
    }
    for (const [s, x, y] of [
      ['U1', 21, 28],
      ['J3', 18, 5.45],
      ['J4', 18.4, 40.4],
      ['J1', 5.7, 33.8],
      ['J2', 54, 20.9],
      ['J5', 54, 32],
      ['J6', 8, 5.45],
      ['J7', 36.5, 43.6],
    ]) {
      b.font = '500 29px Plex';
      b.textBaseline = 'middle';
      b.textAlign = 'center';
      b.fillStyle = '#acc5ce';

      b.fillText(s, ...point(x, y));
    }
    const num = (k, val) => '<section><small>' + k + '</small><strong>' + val + '</strong></section>';
    $('facts').innerHTML =
      num(tr('Total trace length', '线段总长'), dist.toFixed(2) + ' mm') +
      num(tr('Vias', '过孔数'), vias.length) +
      num(tr('Segments', '走线段数'), lines.length) +
      num(tr('Pads', '焊盘数'), pins.length) +
      '<section class="wide"><small>' +
      tr('Connected pins', '网络引脚') +
      '</small><p>' +
      pins.map((p) => p.name).join(' &nbsp; ') +
      '</p></section>';
    $('board').ariaLabel = n + ' ' + pins.map((p) => p.name).join(' ');
  }
  $('net').onchange = inspectNet;
  $('net').oninput = inspectNet;
  board.onclick = (e) => {
    const rect = board.getBoundingClientRect(),
      x = ((e.clientX - rect.left) * 1320) / rect.width,
      y = ((e.clientY - rect.top) * 1036) / rect.height;
    let best = 1e3,
      net;
    for (const o of [...allPads, ...pcb.vias, ...pcb.lines]) {
      const [a, b] = point(o.x, o.y),
        [c, d] = point(o.u ?? o.x, o.v ?? o.y);
      const dx = c - a,
        dy = d - b,
        k = lim(((x - a) * dx + (y - b) * dy) / (dx * dx + dy * dy || 1));
      const dist = Math.hypot(x - a - k * dx, y - b - k * dy);
      if (dist < best) {
        best = dist;
        net = o.net;
      }
    }
    if (best < 28) {
      $('net').value = net;
      inspectNet();
    }
  };
  function detail() {
    const copy = tr(
      [
        ['60 × 46 mm · 3.3 V', 'I²C sensor at the top, SPI display at the bottom.'],
        ['Locate the display clock', 'Look for SCK at U1 pin 13 and J4 pin 2.'],
        ['18 parts · 17 nets', 'Power on the left, UART and key on the right.'],
        ['15.62 mm · One via', 'Follow SCK from U1.13 on top to J4.2 through the bottom layer.'],
        [
          'Reopen the saved design',
          '58 of 58 pins matched. No unrouted connections or strict DRC errors.',
        ],
        [
          'Check the output',
          'Editable project, Gerbers, NC drills, BOM and placements. Review before ordering.',
        ],
      ],
      [
        ['60 × 46 mm · 3.3 V', '上边接 I²C 传感器，下边接 SPI 显示屏。'],
        ['找到屏幕的时钟信号', '看原理图上标为 SCK 的 U1 第 13 脚和 J4 第 2 脚。'],
        ['18 个器件 · 17 条网络', '左侧进电，右侧安排串口和按键。'],
        ['15.62 mm · 1 个过孔', '从 U1 第 13 脚出发，经一次换层连接 J4 第 2 脚。'],
        ['重开工程逐项复核', '58 个引脚全部匹配，待连和严格 DRC 错误均为 0。'],
        ['编辑工程与打样资料', '可编辑工程、Gerber、NC 钻孔、BOM 和贴片坐标。打样前请人工复核。'],
      ],
    )[selected];
    $('mobile-copy').innerHTML = '<b>' + copy[0] + '</b>' + copy[1];
    $('frame').ariaLabel = copy.join(' ');
  }
  function tickFrame() {
    if (running) t = (performance.now() - zero) / 1000;
    if (t >= 18) {
      running = false;
      t = 18;
    }
    draw(Math.min(t, 17.8));
    $('seek').value = t;
    $('counter').textContent = '00:' + String(Math.floor(t)).padStart(2, '0') + ' / 00:18';
    $('play').textContent = running
      ? tr('Pause', '暂停')
      : t >= 18
        ? tr('Replay', '重播')
        : tr('Play', '播放');
    if (selected !== stage(t)) {
      selected = stage(t);
      detail();
      [...$('chapters').children].forEach((btn, i) =>
        btn.setAttribute('aria-pressed', String(i === selected)),
      );
    }
    if (running) timer = requestAnimationFrame(tickFrame);
  }
  function pauseAt(pos) {
    cancelAnimationFrame(timer);
    running = false;
    t = pos;
    tickFrame();
  }
  function toggle() {
    if (running) {
      pauseAt(t);
      return;
    }
    if (t >= 18) t = 0;
    zero = performance.now() - t * 1000;
    running = true;
    tickFrame();
  }
  function localize() {
    document.documentElement.lang = tr('en', 'zh-CN');
    document.title = tr('Chat2PCB · Interactive ATtiny404 PCB demo', 'Chat2PCB · ATtiny404 交互演示');
    $('repo').textContent = tr('View on GitHub', '在 GitHub 查看项目');
    const labels = {
      jump: tr('Inspect traces ↓', '查看走线 ↓'),
      lang: tr('中文', 'EN'),
      title: tr('Explore the 17 nets', '逐条查看 17 个网络'),
      netLabel: tr('Net', '网络'),
      sheetLink: tr('Schematic ↗', '原理图 ↗'),
      pcbLink: tr('PCB export ↗', '原生 PCB ↗'),
      caption: tr(
        'An 18-second replay built from the saved panel design. The timing and sequence are illustrative. Software checks cover this revision only. The board has not been bench-tested.',
        '18 秒动画根据已保存的示例工程制作，步骤顺序和时长为演示安排。软件复核仅适用于这个版本，尚未实物验证。',
      ),
      fine: tr(
        'Choose a net or click a pad or trace. Length is the sum of all routed segments on that net. Ground pours and vertical distances through vias are excluded. The drawing emphasizes the selected traces.',
        '可切换网络，也可点选焊盘或走线。长度取该网络所有走线段的总和，不计铺铜和过孔的垂直距离。图中加粗了选中的走线。',
      ),
    };
    for (const [id, s] of Object.entries(labels)) $(id).textContent = s;
    $('legend').innerHTML = tr(['Top copper', 'Bottom copper', 'Via'], ['顶层走线', '底层走线', '过孔'])
      .map((s) => '<span>' + s + '</span>')
      .join('');
    $('chapters').replaceChildren();
    steps().forEach((s, i) => {
      const btn = document.createElement('button');
      btn.textContent = s;
      btn.onclick = () => pauseAt(marks[i]);
      $('chapters').append(btn);
    });
    $('seek').ariaLabel = tr('Playback position', '播放进度');
    selected = -1;
    inspectNet();
    cancelAnimationFrame(timer);
    tickFrame();
  }
  $('play').onclick = toggle;
  $('seek').oninput = () => pauseAt(+$('seek').value);
  $('lang').onclick = () => {
    zh = !zh;
    const url = new URL(location.href);
    if (zh) url.searchParams.set('lang', 'zh');
    else url.searchParams.delete('lang');
    history.replaceState(null, '', url);
    localize();
  };
  document.addEventListener('keydown', (e) => {
    if (e.target.matches('input,select,button,a')) return;
    if (e.code === 'Space') {
      toggle();
      e.preventDefault();
    }
    if (e.key === 'ArrowRight') pauseAt(marks[Math.min(5, stage(t) + 1)]);
    if (e.key === 'ArrowLeft') pauseAt(marks[Math.max(0, stage(t) - 1)]);
  });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden && running) pauseAt(t);
  });
  localize();
  $('status').hidden = true;
  if (location.hash === '#inspect') $('inspect').scrollIntoView();
  else if (!matchMedia('(prefers-reduced-motion: reduce)').matches) toggle();
}
async function init() {
  const loads = Object.entries(sources).map(async ([name, path]) => {
    const image = new Image();
    image.src = 'assets/' + path;
    await image.decode();
    images[name] = image;
  });
  const fonts = ['500 26px Inter', '700 50px Space', '500 20px Plex'];
  await Promise.all([...loads, ...fonts.map((f) => document.fonts.load(f).catch(() => {}))]);
  start();
}
init().catch(() => {
  document.getElementById('status').textContent =
    'Could not load the demo. Reload this page or use the schematic and PCB links below. / 加载失败，请刷新页面或使用下方图纸链接。';
});
