import { Solar } from 'lunar-typescript';

const fixed: Record<string, string> = {
  '01-01': '元旦',
  '03-08': '妇女节',
  '03-12': '植树节',
  '05-01': '劳动节',
  '05-04': '青年节',
  '06-01': '儿童节',
  '07-01': '建党节',
  '08-01': '建军节',
  '09-10': '教师节',
  '10-01': '国庆节',
};
const traditional = new Set([
  '除夕',
  '春节',
  '元宵节',
  '龙抬头',
  '端午节',
  '七夕节',
  '中元节',
  '中秋节',
  '重阳节',
  '腊八节',
]);

export function calendarLabelsOn(date: string) {
  const [year, month, day] = date.split('-').map(Number);
  const lunar = Solar.fromYmd(year, month, day).getLunar();
  const festivals = lunar.getFestivals().filter((name) => traditional.has(name));
  const term = lunar.getJieQi();
  if (term === '清明') festivals.push('清明节');
  const solar = fixed[date.slice(5)];
  if (solar) festivals.push(solar);
  return { festivals, term };
}
