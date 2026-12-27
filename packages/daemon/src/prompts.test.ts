import { afterEach, describe, expect, it, vi } from 'vitest';
import { describePrompt, PromptBoard } from './prompts.ts';

const BASH = { tool_name: 'Bash', tool_input: { command: 'rm -rf build', description: 'Clean' } };
const QUESTION = {
    tool_name: 'AskUserQuestion',
    tool_input: {
        questions: [
            {
                question: 'Which fruit?',
                header: 'Fruit',
                options: [
                    { label: 'Apple', description: 'red' },
                    { label: 'Banana', description: 'yellow' },
                ],
                multiSelect: false,
            },
        ],
    },
};
const PLAN = { tool_name: 'ExitPlanMode', tool_input: { plan: '1. Write hello.txt', planFilePath: '/tmp/plan.md' } };

afterEach(() => vi.useRealTimers());

function board(enabled = true) {
    let on = enabled;
    const prompts = new PromptBoard({ enabled: () => on, onChange: () => undefined, holdMs: 1000 });
    return {
        prompts,
        turn: (value: boolean) => {
            on = value;
        },
    };
}

const decided = async (output: Promise<string>): Promise<Record<string, unknown>> =>
    (JSON.parse(await output) as { hookSpecificOutput: { decision: Record<string, unknown> } }).hookSpecificOutput
        .decision;

describe('describePrompt', () => {
    it('shows the command of a shell call and offers to allow or deny it', () => {
        expect(describePrompt(BASH)).toEqual({
            kind: 'permission',
            tool: 'Bash',
            detail: 'rm -rf build',
            options: [
                { id: 'allow', label: 'Allow', unlock: true },
                { id: 'deny', label: 'Deny', unlock: false },
            ],
        });
        expect(describePrompt({ tool_name: 'Edit', tool_input: { file_path: '/a/b.ts' } })?.detail).toBe('/a/b.ts');
        expect(describePrompt({ tool_name: 'mcp__x__y', tool_input: { q: 1 } })?.detail).toBe('{"q":1}');
    });

    it('keeps escape sequences out of what a phone shows, and line breaks in', () => {
        const prompt = describePrompt({ tool_name: 'Bash', tool_input: { command: 'echo a\n\u001b[2Jecho b' } });
        expect(prompt?.detail).toBe('echo a\n[2Jecho b');
    });

    it('offers a single-choice question as buttons and every other shape as questions to fill in', () => {
        expect(describePrompt(QUESTION)?.options).toEqual([
            { id: 'option-0', label: 'Apple', unlock: false },
            { id: 'option-1', label: 'Banana', unlock: false },
        ]);
        const [question] = QUESTION.tool_input.questions;
        const ask = (questions: unknown[]) =>
            describePrompt({ tool_name: 'AskUserQuestion', tool_input: { questions } });
        expect(ask([{ ...question, multiSelect: true }])).toMatchObject({
            detail: 'Which fruit?',
            options: [],
            questions: [
                {
                    text: 'Which fruit?',
                    multi: true,
                    options: [
                        { id: 'q0-0', label: 'Apple' },
                        { id: 'q0-1', label: 'Banana' },
                    ],
                },
            ],
        });
        expect(ask([question, { ...question, question: 'And then?' }])).toMatchObject({
            detail: 'Which fruit?\nAnd then?',
            options: [],
            questions: [{ multi: false }, { text: 'And then?', options: [{ id: 'q1-0' }, { id: 'q1-1' }] }],
        });
        expect(ask([question, question])).toBeNull();
        expect(ask([{ ...question, options: [question.options[0], question.options[0]] }])).toBeNull();
        expect(ask([{ ...question, options: [question.options[0]] }])).toBeNull();
        expect(ask([])).toBeNull();
        expect(describePrompt({ tool_name: 'Bash' })).toBeNull();
    });
});

describe('PromptBoard', () => {
    it('holds nothing while the setting is off', async () => {
        const { prompts } = board(false);
        const held = prompts.hold('pane', BASH);
        expect(held.id).toBeNull();
        expect(await held.output).toBe('');
        expect(prompts.list()).toEqual([]);
    });

    it('allows exactly the call it holds, without a rule or a mode change', async () => {
        const { prompts } = board();
        const held = prompts.hold('pane', BASH);
        expect(prompts.forPane('pane')).toMatchObject({ id: held.id, tool: 'Bash', detail: 'rm -rf build' });
        expect(JSON.stringify(prompts.list())).not.toContain('description');
        prompts.answer(held.id!, 'allow', 'iPhone');
        expect(await decided(held.output)).toEqual({ behavior: 'allow' });
        expect(prompts.list()).toEqual([]);
        expect(() => prompts.answer(held.id!, 'allow', 'iPhone')).toThrow('no longer waiting');
    });

    it('denies with a message for Claude, and takes no option it did not offer', async () => {
        const { prompts } = board();
        const held = prompts.hold('pane', BASH);
        expect(() => prompts.answer(held.id!, 'always-allow', 'iPhone')).toThrow('no such option');
        expect(prompts.list()).toHaveLength(1);
        prompts.answer(held.id!, 'deny', 'iPhone\u001b[31m');
        expect(await decided(held.output)).toEqual({
            behavior: 'deny',
            message: 'The user denied this from iPhone[31m through Voltran.',
        });
    });

    it('answers a question with the label of an option, in the input Claude sent', async () => {
        const { prompts } = board();
        const held = prompts.hold('pane', QUESTION);
        prompts.answer(held.id!, 'option-1', 'iPhone');
        expect(await decided(held.output)).toEqual({
            behavior: 'allow',
            updatedInput: { ...QUESTION.tool_input, answers: { 'Which fruit?': 'Banana' } },
        });
    });

    it('answers several questions and several choices the way Claude Code writes them', async () => {
        const { prompts } = board();
        const [question] = QUESTION.tool_input.questions;
        const input = {
            questions: [
                { ...question, multiSelect: true, options: [...question.options, { label: 'Fig, dried' }] },
                { ...question, question: 'And then?' },
            ],
        };
        const held = prompts.hold('pane', { tool_name: 'AskUserQuestion', tool_input: input });
        for (const wrong of [
            ['q0-0'],
            ['q0-0', 'q1-0', 'q1-1'],
            ['q0-0', 'q1-0', 'q2-0'],
            ['q0-0', 'q0-0', 'q1-0'],
            'allow',
        ]) {
            expect(() => prompts.answer(held.id!, wrong, 'iPhone')).toThrow('no such option');
        }
        prompts.answer(held.id!, ['q1-1', 'q0-2', 'q0-0'], 'iPhone');
        expect(await decided(held.output)).toEqual({
            behavior: 'allow',
            updatedInput: { ...input, answers: { 'Which fruit?': 'Apple, "Fig, dried"', 'And then?': 'Banana' } },
        });
        const permission = prompts.hold('pane', BASH);
        expect(() => prompts.answer(permission.id!, ['allow'], 'iPhone')).toThrow('no such option');
    });

    it('approves a plan as it was shown, or sends Claude back to planning', async () => {
        const { prompts } = board();
        const approved = prompts.hold('pane', PLAN);
        prompts.answer(approved.id!, 'allow', 'iPhone');
        expect(await decided(approved.output)).toEqual({ behavior: 'allow', updatedInput: PLAN.tool_input });
        const rejected = prompts.hold('pane', PLAN);
        prompts.answer(rejected.id!, 'deny', 'iPhone');
        expect(await decided(rejected.output)).toMatchObject({ behavior: 'deny' });
    });

    it('lets go when the keyboard answered, the turn ended, the pane exited or time ran out', async () => {
        vi.useFakeTimers();
        const { prompts, turn } = board();
        const ran = prompts.hold('pane', BASH);
        const other = prompts.hold('pane', PLAN);
        prompts.moved('pane', 'PostToolUse', { tool_name: 'Bash' });
        expect(await ran.output).toBe('');
        expect(prompts.list().map((prompt) => prompt.tool)).toEqual(['ExitPlanMode']);
        prompts.moved('other-pane', 'Stop', {});
        expect(prompts.list()).toHaveLength(1);
        prompts.moved('pane', 'Stop', {});
        expect(await other.output).toBe('');

        const exited = prompts.hold('pane', BASH);
        prompts.drop('pane');
        expect(await exited.output).toBe('');

        const slow = prompts.hold('pane', BASH);
        vi.advanceTimersByTime(1000);
        expect(await slow.output).toBe('');

        const off = prompts.hold('pane', BASH);
        turn(false);
        expect(() => prompts.answer(off.id!, 'allow', 'iPhone')).toThrow('no longer waiting');
        prompts.close();
        expect(await off.output).toBe('');
    });
});
