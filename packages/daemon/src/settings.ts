import { existsSync, readFileSync, renameSync, watch, writeFileSync, type FSWatcher } from 'node:fs';
import { basename, dirname } from 'node:path';
import { applyEdits, modify, parse, printParseErrorCode, type ParseError } from 'jsonc-parser';
import {
    DARK_THEME_IDS,
    DEFAULT_SETTINGS,
    LIGHT_THEME_IDS,
    AUTO_SAVES,
    CURSOR_BLINKING,
    CURSOR_STYLES,
    LINE_HIGHLIGHTS,
    LINE_NUMBERS,
    MAX_AUTO_SAVE_DELAY,
    MAX_EDITOR_PADDING,
    MAX_LINE_HEIGHT,
    MIN_AUTO_SAVE_DELAY,
    MIN_LINE_HEIGHT,
    RENDER_WHITESPACE,
    MAX_FONT_SIZE,
    MAX_PUSH_DELAY_SECONDS,
    MAX_TAB_SIZE,
    MAX_UI_FONT_SIZE,
    MIN_FONT_SIZE,
    MIN_TAB_SIZE,
    MIN_UI_FONT_SIZE,
    PUSH_EVENTS,
    applySettingsPatch,
    parseSettings,
    settingsEdits,
    type Settings,
    type SettingsPatch,
    type SettingsState,
} from '@voltran/shared';
import { HttpError } from './hub.ts';

const RELOAD_DELAY_MS = 50;
const FORMATTING = { insertSpaces: true, tabSize: 4, eol: '\n' };

const quoted = (values: readonly string[]): string => values.map((value) => `"${value}"`).join(', ');

export function settingsFileText(settings: Settings): string {
    return [
        '// Voltran settings. Saving this file applies it to every open window.',
        '{',
        '    // "system", "dark" or "light"',
        `    "appearance": ${JSON.stringify(settings.appearance)},`,
        '    "theme": {',
        `        // ${quoted(DARK_THEME_IDS)}`,
        `        "dark": ${JSON.stringify(settings.theme.dark)},`,
        `        // ${quoted(LIGHT_THEME_IDS)}`,
        `        "light": ${JSON.stringify(settings.theme.light)}`,
        '    },',
        '    "terminal": {',
        '        // the name of any installed font',
        `        "fontFamily": ${JSON.stringify(settings.terminal.fontFamily)},`,
        `        // ${MIN_FONT_SIZE} to ${MAX_FONT_SIZE}`,
        `        "fontSize": ${settings.terminal.fontSize}`,
        '    },',
        '    "ui": {',
        '        // the name of any installed font, or empty for the system font',
        `        "fontFamily": ${JSON.stringify(settings.ui.fontFamily)},`,
        `        // ${MIN_UI_FONT_SIZE} to ${MAX_UI_FONT_SIZE}`,
        `        "fontSize": ${settings.ui.fontSize}`,
        '    },',
        '    "sidebar": {',
        '        // "left" or "right"',
        `        "position": ${JSON.stringify(settings.sidebar.position)}`,
        '    },',
        '    "editor": {',
        '        // what "Open the settings file" runs inside Voltran, such as "nvim"',
        '        // empty uses $VISUAL, then $EDITOR, then vim',
        `        "command": ${JSON.stringify(settings.editor.command)},`,
        "        // the editor pane's font: any installed font, or empty for the terminal's",
        `        "fontFamily": ${JSON.stringify(settings.editor.fontFamily)},`,
        `        // ${MIN_FONT_SIZE} to ${MAX_FONT_SIZE}, or null for the terminal's`,
        `        "fontSize": ${JSON.stringify(settings.editor.fontSize)},`,
        `        // ${MIN_TAB_SIZE} to ${MAX_TAB_SIZE}; a file indented otherwise keeps its own`,
        `        "tabSize": ${settings.editor.tabSize},`,
        '        // wrap long lines at the edge of the pane',
        `        "wordWrap": ${settings.editor.wordWrap},`,
        '        // the overview of the file at its right edge',
        `        "minimap": ${settings.editor.minimap},`,
        `        // ${quoted(LINE_NUMBERS)}`,
        `        "lineNumbers": ${JSON.stringify(settings.editor.lineNumbers)},`,
        `        // null for the font's own, or ${MIN_LINE_HEIGHT} to ${MAX_LINE_HEIGHT} times the font size`,
        `        "lineHeight": ${JSON.stringify(settings.editor.lineHeight)},`,
        `        // pixels above the first line: 0 to ${MAX_EDITOR_PADDING}`,
        `        "paddingTop": ${settings.editor.paddingTop},`,
        `        // pixels between the line numbers and the text, on top of the editor's own: 0 to ${MAX_EDITOR_PADDING}`,
        `        "paddingLeft": ${settings.editor.paddingLeft},`,
        '        // join letters such as => and != into one sign, in a font that has them',
        `        "fontLigatures": ${settings.editor.fontLigatures},`,
        `        // ${quoted(CURSOR_STYLES)}`,
        `        "cursorStyle": ${JSON.stringify(settings.editor.cursorStyle)},`,
        `        // ${quoted(CURSOR_BLINKING)}`,
        `        "cursorBlinking": ${JSON.stringify(settings.editor.cursorBlinking)},`,
        `        // show spaces and tabs: ${quoted(RENDER_WHITESPACE)}`,
        `        "renderWhitespace": ${JSON.stringify(settings.editor.renderWhitespace)},`,
        `        // mark the cursor's line: ${quoted(LINE_HIGHLIGHTS)}`,
        `        "renderLineHighlight": ${JSON.stringify(settings.editor.renderLineHighlight)},`,
        '        // vertical lines at these columns, such as [80, 120]',
        `        "rulers": ${JSON.stringify(settings.editor.rulers)},`,
        '        // indent with spaces (true) or tabs (false) where a file does not show which',
        `        "insertSpaces": ${settings.editor.insertSpaces},`,
        "        // take the indentation from each file's own lines",
        `        "detectIndentation": ${settings.editor.detectIndentation},`,
        '        // give each level of matching brackets its own colour',
        `        "bracketPairColorization": ${settings.editor.bracketPairColorization},`,
        '        // type the closing bracket or quote with the opening one',
        `        "autoClosingBrackets": ${settings.editor.autoClosingBrackets},`,
        '        // suggest words from the file while typing',
        `        "quickSuggestions": ${settings.editor.quickSuggestions},`,
        '        // fold blocks of code from the gutter',
        `        "folding": ${settings.editor.folding},`,
        '        // keep the enclosing blocks at the top while scrolling',
        `        "stickyScroll": ${settings.editor.stickyScroll},`,
        '        // animate scrolling',
        `        "smoothScrolling": ${settings.editor.smoothScrolling},`,
        '        // scroll on past the last line',
        `        "scrollBeyondLastLine": ${settings.editor.scrollBeyondLastLine},`,
        '        // on save, remove spaces at the ends of lines',
        `        "trimTrailingWhitespace": ${settings.editor.trimTrailingWhitespace},`,
        '        // on save, end the file with a newline',
        `        "insertFinalNewline": ${settings.editor.insertFinalNewline},`,
        `        // ${quoted(AUTO_SAVES)}`,
        `        "autoSave": ${JSON.stringify(settings.editor.autoSave)},`,
        `        // milliseconds after the last change, for afterDelay: ${MIN_AUTO_SAVE_DELAY} to ${MAX_AUTO_SAVE_DELAY}`,
        `        "autoSaveDelay": ${settings.editor.autoSaveDelay}`,
        '    },',
        '    "git": {',
        "        // look up the pull request of each session's branch with the GitHub CLI (gh)",
        `        "pullRequests": ${settings.git.pullRequests}`,
        '    },',
        '    "push": {',
        '        // notify the phones paired in ⌘K → Phone notifications',
        `        "enabled": ${settings.push.enabled},`,
        `        // any of ${quoted(PUSH_EVENTS)}`,
        `        "events": ${JSON.stringify(settings.push.events)},`,
        '        // "minimal" says only that something needs you; "context" adds the project, the agent, the',
        '        // session title and what it waits for (a question, a plan, a tool to allow); "full" adds',
        '        // what the agent says, which can include a command',
        `        "content": ${JSON.stringify(settings.push.content)},`,
        `        // how long a pane waits for you before your phone hears of it, 0 to ${MAX_PUSH_DELAY_SECONDS}`,
        `        "delaySeconds": ${settings.push.delaySeconds},`,
        '        // the optional iOS app (voltran-ios): while false, the daemon pairs no app, takes no APNs',
        '        // key and sends nothing through one',
        `        "iosApp": ${settings.push.iosApp},`,
        '        // let that app allow or deny what Claude Code asks, approve a plan and pick an answer, on',
        '        // this network only; the dialog stays open at the computer and the first answer counts',
        `        "remoteAnswers": ${settings.push.remoteAnswers},`,
        '        // let that app read projects, sessions, pane statuses and Claude conversations, on this',
        '        // network only; a listener on your LAN address then stays open while a phone is paired',
        `        "remoteView": ${settings.push.remoteView}`,
        '    },',
        '    "updates": {',
        '        // once a day, ask registry.npmjs.org for the latest version and say when there is a newer one',
        `        "check": ${settings.updates.check}`,
        '    },',
        '    // open the agents view whenever an agent hands work to another agent, and a summary when they finish',
        `    "autoAgenticViewEnabled": ${settings.autoAgenticViewEnabled}`,
        '}',
        '',
    ].join('\n');
}

const shellQuote = (text: string): string => `'${text.replaceAll("'", `'\\''`)}'`;

export function editorCommand(editor: string, path: string, env: NodeJS.ProcessEnv): string {
    return `${editor.trim() || env.VISUAL || env.EDITOR || 'vim'} ${shellQuote(path)}`;
}

function parseText(text: string): { raw: unknown; error: string | null } {
    if (!text.trim()) {
        return { raw: {}, error: null };
    }
    const errors: ParseError[] = [];
    const raw = parse(text, errors, { allowTrailingComma: true });
    if (errors.length === 0) {
        return { raw, error: null };
    }
    const before = text.slice(0, errors[0].offset).split('\n');
    return {
        raw: null,
        error: `not valid JSON: ${printParseErrorCode(errors[0].error)} at line ${before.length}, column ${before[before.length - 1].length + 1}`,
    };
}

// The file is the source of truth: the daemon reloads it whenever it changes on disk and writes a
// change made in the UI back into it, editing only the keys that changed so comments survive.
export class SettingsFile {
    readonly path: string;
    private current: SettingsState;
    private lastValid: Settings = DEFAULT_SETTINGS;
    private watcher: FSWatcher | null = null;
    private timer: ReturnType<typeof setTimeout> | null = null;
    private readonly onChange: (state: SettingsState) => void;

    constructor(path: string, onChange: (state: SettingsState) => void) {
        this.path = path;
        this.onChange = onChange;
        this.current = this.read();
    }

    state(): SettingsState {
        return this.current;
    }

    update(patch: SettingsPatch): SettingsState {
        const text = existsSync(this.path) ? readFileSync(this.path, 'utf8') : null;
        if (text === null) {
            this.write(settingsFileText(applySettingsPatch(this.current.settings, patch)));
        } else {
            const { raw, error } = parseText(text);
            if (error) {
                throw new HttpError(409, `${this.path} is ${error}. Fix it first.`);
            }
            if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
                throw new HttpError(409, `${this.path} must hold an object. Fix it first.`);
            }
            let next = text.trim() ? text : '{}\n';
            for (const { path, value } of settingsEdits(patch)) {
                next = applyEdits(next, modify(next, path, value, { formattingOptions: FORMATTING }));
            }
            this.write(next);
        }
        this.reload();
        return this.current;
    }

    create(): void {
        if (!existsSync(this.path)) {
            this.write(settingsFileText(this.current.settings));
            this.reload();
        }
    }

    // Editors save by replacing the file, so the folder is watched rather than the file itself.
    watch(): void {
        this.watcher = watch(dirname(this.path), (_event, name) => {
            if (name !== null && name !== basename(this.path)) {
                return;
            }
            if (this.timer) {
                clearTimeout(this.timer);
            }
            this.timer = setTimeout(() => {
                this.timer = null;
                this.reload();
            }, RELOAD_DELAY_MS);
        });
        this.watcher.on('error', () => this.close());
    }

    close(): void {
        if (this.timer) {
            clearTimeout(this.timer);
            this.timer = null;
        }
        this.watcher?.close();
        this.watcher = null;
    }

    private reload(): void {
        const next = this.read();
        if (JSON.stringify(next) !== JSON.stringify(this.current)) {
            this.current = next;
            this.onChange(next);
        }
    }

    private read(): SettingsState {
        if (!existsSync(this.path)) {
            this.lastValid = DEFAULT_SETTINGS;
            return { settings: DEFAULT_SETTINGS, problems: [], exists: false, path: this.path };
        }
        let text: string;
        try {
            text = readFileSync(this.path, 'utf8');
        } catch (error) {
            return {
                settings: this.lastValid,
                problems: [`could not be read: ${error instanceof Error ? error.message : error}`],
                exists: true,
                path: this.path,
            };
        }
        const { raw, error } = parseText(text);
        if (error) {
            return { settings: this.lastValid, problems: [error], exists: true, path: this.path };
        }
        const { settings, problems } = parseSettings(raw);
        this.lastValid = settings;
        return { settings, problems, exists: true, path: this.path };
    }

    private write(text: string): void {
        const temporary = `${this.path}.${process.pid}.tmp`;
        writeFileSync(temporary, text, { mode: 0o600 });
        renameSync(temporary, this.path);
    }
}
