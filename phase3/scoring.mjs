import { canonical, grade, QUESTIONS } from '../core.mjs';

const colorAlternatives = new Set(['青', 'あお', '青い', 'あおい', '白', 'しろ', '白い', 'しろい', '黒', 'くろ', '黒い', 'くろい', '紫', 'むらさき']);
const numberAlternatives = new Set(['〇', '零', 'れい', '一', 'いち', '二', 'に', '三', 'さん', '四', 'よん', '六', 'ろく', '七', 'なな', '八', 'はち', '九', 'きゅう', '十', 'じゅう']);

export const questions = [
  ...QUESTIONS,
  { text: '一週間は何日ですか？', answers: ['7', '七', 'なな', 'なのか', 'しち'] },
  { text: '朝、会ったときのあいさつは？', answers: ['おはよう', 'おはようございます'] },
  { text: '雨の日にどんな遊びをしますか？' },
];

export function evaluate(text, index, confirmed) {
  const automatic = index < QUESTIONS.length ? grade(text, index) : null;
  if (automatic?.code === 'correct' || automatic?.code === 'free') return automatic;

  const answer = canonical(text).replace(/^(?:答えは|こたえは|りんごは)/u, '').replace(/(?:です|だよ|だ)$/u, '');
  const number = answer.replace(/(?:個|こ|つ)$/u, '');
  if (index >= QUESTIONS.length && answer) {
    const answers = questions[index].answers;
    if (!answers) return { code: 'free', label: '自由回答を文字起こししました。' };
    const spoken = index === 7 ? answer.replace(/(?:日間|日|にち)$/u, '') : answer;
    if (answers.includes(spoken)) return { code: 'correct', label: 'せいかい！' };
    if (index === 7 && confirmed && /^\d{1,2}$/u.test(spoken) && Number(spoken) !== 7) {
      return { code: 'incorrect', label: '不正解（録音と文字起こしの一致を確認済み）' };
    }
  }
  const clearMismatch = (index === 0 && colorAlternatives.has(answer)) ||
    (index === 1 && (numberAlternatives.has(number) || (/^\d{1,2}$/u.test(number) && Number(number) !== 5)));
  if (confirmed && clearMismatch) return { code: 'incorrect', label: '不正解（録音と文字起こしの一致を確認済み）' };
  return { code: 'unrecognized', label: '認識不能・判定保留。録音を確認するか、もう一度おしえてね。' };
}
