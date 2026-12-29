import type { DefaultImport } from '$lib/types/generic';

type LanguageCode = string;
type Namespace = string;

export type GenericImport = DefaultImport<unknown>;
export type LocalizationContent = Record<string, string>;
export type StructuredLocfileInfo = Record<
    LanguageCode,
    Record<Namespace, {
        prefix: string;
        importer: GenericImport;
    }[]>
>;
