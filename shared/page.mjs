// Fills in the settings at the top of index.html.

export function pollMinutes(value = process.env.POLL_MINUTES) {
  if (!/^[1-9]\d*$/.test(value || '1')) throw new Error('POLL_MINUTES must be a whole number of minutes, 1 or more. NDW has nothing new more often than that.');
  return value || '1';
}

export function fillIn(html, settings) {
  for (const [name, value] of Object.entries(settings)) {
    const empty = `<meta name="${name}" content="">`;
    if (!html.includes(empty)) throw new Error(`index.html has no empty ${name} setting`);
    html = html.replace(empty, `<meta name="${name}" content="${value}">`);
  }
  return html;
}
