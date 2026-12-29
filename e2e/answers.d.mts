export function readAll(base: string): Promise<Array<[type: string, name: string, answer: unknown]>>;
export function readRefusals(base: string): Promise<Array<[asked: string, status: number, words: string | null]>>;
export function differences(real: unknown, made: unknown): string[];
export function sizes(answer: unknown): Map<string, number>;
