export const escape = (value) =>
  String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("\r", "&#13;");
const paths = {
  gauge: '<path d="M4.5 18a9 9 0 1 1 15 0M12 14l4-5"/><circle cx="12" cy="14" r="1"/>',
  mic: '<rect x="9" y="2" width="6" height="13" rx="3"/><path d="M5 11v1a7 7 0 0 0 14 0v-1M12 19v3"/>',
  trash: '<path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v5m4-5v5"/>',
  pin: '<path d="m15 3 6 6-4 1-4 5v4l-8-8h4l5-4 1-4zM9 15l-6 6"/>',
  filter: '<path d="M3 5h18M6 12h12M9 19h6"/>',
  more: '<circle cx="5" cy="12" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/>',
  link: '<path d="m9 15 6-6M7 10l-2 2a5 5 0 0 0 7 7l2-2m3-3 2-2a5 5 0 0 0-7-7l-2 2"/>',
  home: '<path d="m3 10 9-7 9 7v10h-6v-7H9v7H3z"/>',
  repository: '<path d="M5 18V6q0-3 3-3h11v14H8a2 2 0 0 0 0 4h11v-4M9 3v14"/>',
  folderOpen:
    '<path d="M3 17V6a2 2 0 0 1 2-2h5l2 2.5h7A2 2 0 0 1 21 9M3 18l3-7h16l-3 8H5a2 2 0 0 1-2-1Z"/>',
  folderPlus:
    '<path d="M3 7a2 2 0 0 1 2-2h5l2.5 2.5H19a2 2 0 0 1 2 2V17a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2ZM12 10.5v5m-2.5-2.5h5"/>',
  branch:
    '<circle cx="6" cy="6" r="2.5"/><circle cx="6" cy="18" r="2.5"/><circle cx="18" cy="6" r="2.5"/><path d="M6 8.5v7M18 9q0 7-10 7"/>',
  save: '<path d="M12 3v12m-5-5 5 5 5-5M4 15v4a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-4"/>',
  copy: '<rect x="8" y="8" width="13" height="13" rx="3"/><path d="M16 5a2 2 0 0 0-2-2H6a3 3 0 0 0-3 3v8a2 2 0 0 0 2 2"/>',
  back: '<path d="m14 5-7 7 7 7"/>',
  panel: '<rect x="3" y="4" width="18" height="16" rx="3"/><path d="M9 4v16"/>',
  write:
    '<path d="M12 5H6a3 3 0 0 0-3 3v10a3 3 0 0 0 3 3h10a3 3 0 0 0 3-3v-6M16 5l3 3M9 15l.8-3.8L18 3a2.12 2.12 0 0 1 3 3l-8.2 8.2z"/>',
  search: '<circle cx="10.5" cy="10.5" r="6.8"/><path d="m16 16 5 5"/>',
  close: '<path d="m6 6 12 12M18 6 6 18"/>',
  power: '<path d="M12 3v9M6 6a9 9 0 1 0 12 0"/>',
  refresh: '<path d="M20 4v6h-6M20 10a8 8 0 1 0-1 7"/>',
  check: '<path d="m5 12 4.5 4.5L19 7"/>',
  archive:
    '<rect x="3" y="4" width="18" height="4" rx="1"/><path d="M5 8v10c0 1 1 2 2 2h10c1 0 2-1 2-2V8m-9 4h4"/>',
  reopen: '<path d="M5 10a8 8 0 1 1 .2 6M5 4v6h6"/>',
  folder: '<path d="M3 7a2 2 0 0 1 2-2h5l2.5 2.5H19a2 2 0 0 1 2 2V17a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z"/>',
  chat: '<path d="M20.5 12a8 8 0 0 1-8.5 8 10 10 0 0 1-4.2-1L3 20.5 4.5 16A8.5 8.5 0 1 1 20.5 12Z"/>',
  arrow: '<path d="M12 19V5m-6.5 6.5L12 5l6.5 6.5"/>',
  down: '<path d="m6 9 6 6 6-6"/>',
  right: '<path d="m9 6 6 6-6 6"/>',
  plus: '<path d="M5 12h14M12 5v14"/>',
  laptop: '<rect x="4" y="4" width="16" height="13" rx="2"/><path d="M2 19.5h20"/>',
  desktop: '<rect x="2.5" y="4" width="19" height="13" rx="2"/><path d="M12 17v3m-4 0h8"/>',
  pi: '<rect x="5" y="5" width="14" height="14" rx="2"/><rect x="9" y="9" width="6" height="6" rx="1"/><path d="M9 2v3m6-3v3M9 19v3m6-3v3M2 9h3m-3 6h3m14-6h3m-3 6h3"/>',
  terminal: '<rect x="2.5" y="4" width="19" height="16" rx="2.5"/><path d="m7 9 3 3-3 3m6 0h4"/>',
  expand: '<path d="M4 10V4h6m4 0h6v6M4 14v6h6m4 0h6v-6"/>',
  model: '<path d="m12 3 9 5-9 5-9-5 9-5Zm-9 9 9 5 9-5M3 16l9 5 9-5"/>',
  file: '<path d="M13 3H6v18h12V8zM13 3v5h5M9 12h6m-6 4h4"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.4 1.4m11.2 11.2L19 19M5 19l1.4-1.4M17.6 6.4 19 5"/>',
  dusk: '<path d="M3 17h18M7 21h10M6 17a6 6 0 0 1 12 0M12 4v3M4 8l2 2m14-2-2 2"/>',
  moon: '<path d="M20.6 14A9 9 0 0 1 10 3.4 9 9 0 1 0 20.6 14Z"/>',
  shield: '<path d="m12 3 8 3v6q0 5.5-8 9-8-3.5-8-9V6zM9 12l2 2 4-4"/>',
};

export function icon(name, size = 18) {
  return `<svg aria-hidden="true" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round">${paths[name]}</svg>`;
}
