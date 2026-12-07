import zhCN from '../locales/zh-CN.json';
import enUS from '../locales/en-US.json';

const dictionaries = { 'zh-CN': zhCN, 'en-US': enUS } as const;
type Lang = keyof typeof dictionaries;

function currentLang(): Lang {
  const lang = typeof navigator !== 'undefined' ? navigator.language : 'zh-CN';
  return lang.toLowerCase().startsWith('zh') ? 'zh-CN' : 'en-US';
}

const lang: Lang = currentLang();

export function t(key: keyof typeof zhCN): string {
  return dictionaries[lang][key] ?? zhCN[key] ?? key;
}

export function locale(): Lang {
  return lang;
}
