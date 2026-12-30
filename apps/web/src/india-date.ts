const indiaDate = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', dateStyle: 'short' });

export function indiaDay(timestamp = Date.now()) {
  return indiaDate.format(timestamp);
}
