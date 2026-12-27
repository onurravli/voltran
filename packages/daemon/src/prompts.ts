import { randomBytes } from 'node:crypto';
import type { PromptQuestion, PromptView } from '@voltran/shared';
import { oneLine } from './status.ts';

// What Claude Code asks the user before it goes on: to allow a tool, to approve a plan, or to pick
// an answer. Its PermissionRequest hook waits here while the dialog stays open in the terminal, so
// the keyboard and a paired phone can both answer and the first one counts. An answer is one of the
// options made here from the request the hook itself brought, never text from the phone, and none
// of them changes a permission rule or the permission mode.

interface Pending extends PromptView {
    input: Record<string, unknown>;
    settle: (output: string) => void;
    timer: ReturnType<typeof setTimeout>;
}

export interface PromptBoardOptions {
    enabled: () => boolean;
    onChange: () => void;
    holdMs?: number;
    now?: () => number;
}

const HOLD_MS = 9 * 60_000;
const MAX_DETAIL = 4000;
const MAX_QUESTION = 300;
const MAX_QUESTIONS = 4;
const MAX_CHOICES = 6;
const ALLOW = 'allow';
const DENY = 'deny';

const text = (value: unknown, max: number): string => {
    if (typeof value !== 'string') {
        return '';
    }
    const kept = value.replace(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f]/g, '').trim();
    return kept.length > max ? `${kept.slice(0, max - 1)}…` : kept;
};

function permissionDetail(tool: string, input: Record<string, unknown>): string {
    const named = tool === 'Bash' ? input.command : (input.file_path ?? input.url ?? input.path ?? input.pattern);
    return text(named, MAX_DETAIL) || text(JSON.stringify(input), MAX_DETAIL);
}

type Described = Pick<PromptView, 'kind' | 'tool' | 'detail' | 'options' | 'questions'>;

export function describePrompt(payload: Record<string, unknown>): Described | null {
    const tool = oneLine(payload.tool_name, 80);
    const input = payload.tool_input;
    if (!tool || !input || typeof input !== 'object' || Array.isArray(input)) {
        return null;
    }
    const fields = input as Record<string, unknown>;
    if (tool === 'AskUserQuestion') {
        const asked = Array.isArray(fields.questions) ? (fields.questions as Record<string, unknown>[]) : [];
        const questions: PromptQuestion[] = asked.map((question, index) => ({
            text: text(question?.question, MAX_QUESTION),
            multi: question?.multiSelect === true,
            options: (Array.isArray(question?.options) ? (question.options as Record<string, unknown>[]) : []).map(
                (option, at) => ({ id: `q${index}-${at}`, label: oneLine(option?.label, 80) ?? '' }),
            ),
        }));
        const answerable = (question: PromptQuestion): boolean =>
            question.text !== '' &&
            question.options.length >= 2 &&
            question.options.length <= MAX_CHOICES &&
            question.options.every((option) => option.label !== '') &&
            new Set(question.options.map((option) => option.label)).size === question.options.length;
        if (
            questions.length < 1 ||
            questions.length > MAX_QUESTIONS ||
            !questions.every(answerable) ||
            new Set(asked.map((question) => question.question)).size !== asked.length
        ) {
            return null;
        }
        const [only] = questions;
        return {
            kind: 'question',
            tool,
            detail: questions.map((question) => question.text).join('\n'),
            options:
                questions.length === 1 && !only.multi
                    ? only.options.map((option, at) => ({ id: `option-${at}`, label: option.label, unlock: false }))
                    : [],
            questions,
        };
    }
    if (tool === 'ExitPlanMode') {
        return {
            kind: 'plan',
            tool,
            detail: text(fields.plan, MAX_DETAIL) || 'Plan ready for review',
            options: [
                { id: ALLOW, label: 'Approve', unlock: true },
                { id: DENY, label: 'Keep planning', unlock: false },
            ],
        };
    }
    return {
        kind: 'permission',
        tool,
        detail: permissionDetail(tool, fields),
        options: [
            { id: ALLOW, label: 'Allow', unlock: true },
            { id: DENY, label: 'Deny', unlock: false },
        ],
    };
}

// How Claude Code writes several chosen labels as one answer.
const joined = (labels: string[]): string =>
    labels.map((label) => (label.includes(',') ? `"${label}"` : label)).join(', ');

// The answers object of AskUserQuestion from the ids chosen: one option for each question, or at
// least one where the question takes several. Anything else is no answer at all.
function questionAnswers(prompt: Pick<Pending, 'input' | 'questions'>, chosen: string[]): Record<string, string> {
    const questions = prompt.questions ?? [];
    const asked = prompt.input.questions as Record<string, unknown>[];
    const ids = chosen.map((id) => (questions.length === 1 && /^option-\d+$/.test(id) ? `q0-${id.slice(7)}` : id));
    const answers: Record<string, string> = {};
    let used = 0;
    questions.forEach((question, index) => {
        const labels = question.options.filter((option) => ids.includes(option.id)).map((option) => option.label);
        if (labels.length === 0 || (!question.multi && labels.length > 1)) {
            throw new Error('no such option');
        }
        used += labels.length;
        answers[asked[index].question as string] = question.multi ? joined(labels) : labels[0];
    });
    if (used !== ids.length || new Set(ids).size !== ids.length) {
        throw new Error('no such option');
    }
    return answers;
}

// The hook's answer to Claude Code. "allow" carries no updatedPermissions, so it allows this one call.
export function decision(
    prompt: Pick<Pending, 'kind' | 'input' | 'options' | 'questions'>,
    chosen: string | string[],
    by: string,
): string {
    const from = oneLine(by, 40) ?? 'a phone';
    let behavior: Record<string, unknown>;
    if (prompt.kind === 'question') {
        const answers = questionAnswers(prompt, typeof chosen === 'string' ? [chosen] : chosen);
        behavior = { behavior: 'allow', updatedInput: { ...prompt.input, answers } };
    } else if (typeof chosen !== 'string' || !prompt.options.some((each) => each.id === chosen)) {
        throw new Error('no such option');
    } else if (chosen === ALLOW) {
        behavior = prompt.kind === 'plan' ? { behavior: 'allow', updatedInput: prompt.input } : { behavior: 'allow' };
    } else {
        behavior = {
            behavior: 'deny',
            message:
                prompt.kind === 'plan'
                    ? `The user chose to keep planning, from ${from} through Voltran.`
                    : `The user denied this from ${from} through Voltran.`,
        };
    }
    return JSON.stringify({ hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: behavior } });
}

export class PromptBoard {
    private readonly options: PromptBoardOptions;
    private readonly now: () => number;
    private pending: Pending[] = [];

    constructor(options: PromptBoardOptions) {
        this.options = options;
        this.now = options.now ?? Date.now;
    }

    // Resolves with what the hook prints: a decision, or nothing, which leaves the dialog to the keyboard.
    hold(paneId: string, payload: Record<string, unknown>): { id: string | null; output: Promise<string> } {
        const described = this.options.enabled() ? describePrompt(payload) : null;
        if (!described) {
            return { id: null, output: Promise.resolve('') };
        }
        const id = randomBytes(16).toString('base64url');
        const output = new Promise<string>((settle) => {
            this.pending.push({
                ...described,
                id,
                paneId,
                createdAt: this.now(),
                input: payload.tool_input as Record<string, unknown>,
                settle,
                timer: setTimeout(() => this.release(id), this.options.holdMs ?? HOLD_MS),
            });
        });
        this.options.onChange();
        return { id, output };
    }

    private take(id: string): Pending | null {
        const prompt = this.pending.find((each) => each.id === id) ?? null;
        if (prompt) {
            this.pending = this.pending.filter((each) => each !== prompt);
            clearTimeout(prompt.timer);
        }
        return prompt;
    }

    release(id: string): void {
        const prompt = this.take(id);
        if (prompt) {
            prompt.settle('');
            this.options.onChange();
        }
    }

    answer(id: string, chosen: string | string[], by: string): PromptView {
        const prompt = this.pending.find((each) => each.id === id);
        if (!prompt || !this.options.enabled()) {
            throw new Error('That is no longer waiting for an answer.');
        }
        const output = decision(prompt, chosen, by);
        this.take(id);
        prompt.settle(output);
        this.options.onChange();
        return this.view(prompt);
    }

    // A dialog answered at the keyboard leaves its hook waiting, so what Claude does next ends the wait.
    moved(paneId: string, event: string, payload: Record<string, unknown>): void {
        const mine = this.pending.filter((each) => each.paneId === paneId);
        if (event === 'PostToolUse') {
            const done = mine.find((each) => each.tool === payload.tool_name);
            if (done) {
                this.release(done.id);
            }
        } else if (['Stop', 'UserPromptSubmit', 'SessionStart', 'SessionEnd'].includes(event)) {
            mine.forEach((each) => this.release(each.id));
        }
    }

    drop(paneId: string): void {
        this.pending.filter((each) => each.paneId === paneId).forEach((each) => this.release(each.id));
    }

    private view({ input: _input, settle: _settle, timer: _timer, ...view }: Pending): PromptView {
        return view;
    }

    list(): PromptView[] {
        return this.pending.map((each) => this.view(each));
    }

    forPane(paneId: string): PromptView | null {
        const prompt = this.pending.find((each) => each.paneId === paneId);
        return prompt ? this.view(prompt) : null;
    }

    close(): void {
        [...this.pending].forEach((each) => this.release(each.id));
    }
}
