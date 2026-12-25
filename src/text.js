export const plain = (s) => String(s ?? '').normalize('NFD').replace(/\p{M}/gu, '').replace(/[đĐ]/g, 'd').toLowerCase();

const PHONE = /(?<!\d)(?:\+?84|0)(?:[\s.-]?\d){9}(?!\d)/g;
const THOUSANDS = /(?<![\da-z:.,/])(\d{1,3})[.,](\d{3})(?!\d)/g;

export const clean = (s) => plain(s).replace(PHONE, ' ').replace(THOUSANDS, '$1$2');

export function tokenize(cleaned) {
  return cleaned
    .replace(/(\d)h(?=\d)/g, '$1 h ')
    .replace(/(\d)(?=[a-z])/g, '$1 ')
    .replace(/(\d k)(?=ghep)/g, '$1 ')
    .match(/[a-z0-9]+/g) || [];
}

export const tokensOf = (s) => tokenize(clean(s));
