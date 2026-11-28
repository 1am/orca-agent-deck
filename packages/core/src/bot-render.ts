import type { BotView } from './bots.ts';

const FONT_STACK = 'Helvetica, Arial, Liberation Sans, DejaVu Sans, sans-serif';
const esc = (s: string) =>
  s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c] ?? c);

function text(
  x: number,
  y: number,
  fs: number,
  str: string,
  o: { anchor?: string; ink?: string; outline?: boolean } = {},
): string {
  const attrs = `x="${x}" y="${y}" font-size="${fs}" font-weight="600"${o.anchor ? ` text-anchor="${o.anchor}"` : ''}`;
  const t = esc(str);
  const outline = o.outline ?? true;
  const width = fs >= 18 && fs <= 39 ? 3 : 2;
  return (
    (outline
      ? `<text ${attrs} fill="#000" stroke="#000" stroke-width="${width}" stroke-linejoin="round" opacity=".45">${t}</text>`
      : '') + `<text ${attrs}${o.ink ? ` fill="${o.ink}"` : ' fill="#ffffff"'}>${t}</text>`
  );
}

/** Bot marks from the page-1 sheet, original simple glyphs on a 40 x 40 grid. */
const BOT_ART: Record<BotView['key'], (ink: string) => string> = {
  orca: (ink) =>
    `<g fill="none" stroke="${ink}" stroke-width="3.6" stroke-linecap="round" stroke-linejoin="round"><rect x="8" y="14" width="24" height="18" rx="5"/><path d="M20 14V8"/></g><circle cx="20" cy="6.5" r="2.6" fill="${ink}"/><circle cx="15" cy="23" r="2.4" fill="${ink}"/><circle cx="25" cy="23" r="2.4" fill="${ink}"/>`,
  cursorvers: (ink) =>
    `<path d="M30.5 12.5A12 12 0 1 0 30.5 27.5" fill="none" stroke="${ink}" stroke-width="3.6" stroke-linecap="round"/><circle cx="30" cy="20" r="3.4" fill="${ink}"/>`,
  kyorin: (ink) =>
    `<path d="M4 21h7l3.5-8 5.5 15 4.5-12 2.5 5H36" fill="none" stroke="${ink}" stroke-width="3.6" stroke-linecap="round" stroke-linejoin="round"/>`,
};

function clockAt(cx: number, cy: number): string {
  return `<circle cx="${cx}" cy="${cy}" r="14" fill="#666575" stroke="#ffffff" stroke-width="2.5"/><path d="M${cx} ${cy - 7}v7l5 3" fill="none" stroke="#ffffff" stroke-width="2.4" stroke-linecap="round"/>`;
}

function stateBadge(state: BotView['state']): string {
  if (state === 'offline')
    return `<circle cx="112" cy="24" r="17" fill="#666575" stroke="#ffffff" stroke-width="2.5"/><path d="M105 17l14 14M119 17l-14 14" stroke="#ffffff" stroke-width="3.5" stroke-linecap="round"/>`;
  if (state === 'missing')
    return (
      `<circle cx="112" cy="24" r="17" fill="#666575" stroke="#ffffff" stroke-width="2.5"/>` +
      text(112, 32, 24, '?', { anchor: 'middle', outline: false })
    );
  return '';
}

/**
 * Bot key, page-1 案 3: one dark ground for every state, a white disc with the Bot's mark,
 * and the ring tells the state. No state words or times; every name is at least 22 px.
 *
 * `picture` is the user's own image for the key (a data URL of a PNG or JPEG, see
 * `loadKeyPicture`), drawn round in place of the mark. The ring, badge, dimming and name stay.
 * `id` tells apart copies of the drawing on one sheet (clip and gradient ids); only its letters,
 * digits, `-` and `_` are used.
 */
export function renderBotKey(
  view: BotView,
  o: { size?: 72 | 144; picture?: string | null; id?: string } = {},
): string {
  const size = o.size ?? 144;
  const id = (o.id ?? 'bot').replace(/[^\w-]/g, '');
  const cx = 72;
  const cy = 58;
  let ring: string;
  if (view.state === 'working') {
    ring = `<circle cx="${cx}" cy="${cy}" r="40" fill="none" stroke="#3fb4ff" stroke-width="7" stroke-dasharray="188 64" stroke-linecap="round" transform="rotate(-90 72 58)"/>`;
  } else if (view.state === 'needs') {
    ring = `<circle cx="${cx}" cy="${cy}" r="40" fill="none" stroke="#ffb020" stroke-width="7"/>`;
  } else {
    const opacity = view.state === 'idle' ? '.78' : '1';
    ring = `<circle cx="${cx}" cy="${cy}" r="40" fill="none" stroke="#9a98a8" stroke-width="7" stroke-dasharray="6 7" opacity="${opacity}"/>`;
  }
  const dim = view.state === 'paused' || view.state === 'offline' || view.state === 'missing';
  const picture = o.picture && /^data:image\/(png|jpeg);base64,[A-Za-z0-9+/=]+$/.test(o.picture);
  const disc =
    `<circle cx="${cx}" cy="${cy}" r="30" fill="#ffffff"/>` +
    (picture
      ? `<image href="${o.picture}" x="${cx - 30}" y="${cy - 30}" width="60" height="60" preserveAspectRatio="xMidYMid slice" clip-path="url(#cb-${id})"/>`
      : `<g transform="translate(${cx - 22} ${cy - 22}) scale(1.1)">${BOT_ART[view.key](view.color)}</g>`);
  const count =
    view.state === 'needs' && view.needs !== null
      ? `<circle cx="112" cy="24" r="19" fill="#ffb020" stroke="#ffffff" stroke-width="3"/>` +
        text(112, 33, 26, String(view.needs), { anchor: 'middle' })
      : stateBadge(view.state) || (view.stale ? clockAt(112, 24) : '');
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 144 144" data-state="${view.state}" data-label="${esc(view.name)}" data-line2="${view.needs === null ? '' : String(view.needs)}" font-family="${FONT_STACK}" font-weight="600">` +
    `<defs><linearGradient id="ga-${id}" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#1e2130"/><stop offset="1" stop-color="#3b4058"/></linearGradient>` +
    (picture ? `<clipPath id="cb-${id}"><circle cx="${cx}" cy="${cy}" r="30"/></clipPath>` : '') +
    `</defs>` +
    `<rect width="144" height="144" fill="#1e2130"/><rect width="144" height="144" fill="url(#ga-${id})"/>` +
    ring +
    (dim ? `<g opacity=".55">${disc}</g>` : disc) +
    count +
    text(72, 130, 22, view.name, { anchor: 'middle' }) +
    `</svg>`
  );
}
