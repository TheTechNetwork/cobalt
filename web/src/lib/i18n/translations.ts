import { I18n } from 'sveltekit-i18n';
import stores from '@sveltekit-i18n/extension-stores';

import type { Config } from 'sveltekit-i18n';
import type {
    GenericImport,
    StructuredLocfileInfo,
    LocalizationContent
} from '$lib/types/i18n';

import _languages from '$i18n/languages.json';

const locFiles = import.meta.glob('$i18n/*/**/*.json');
const parsedLocfiles: StructuredLocfileInfo = {};

for (const [path, loader] of Object.entries(locFiles)) {
    const [, , lang, ...keyComponents] = path.split('/');
    const [namespace, ...nested] = keyComponents.map(k => k.replace('.json', ''));

    parsedLocfiles[lang] ??= {};
    parsedLocfiles[lang][namespace] ??= [];
    parsedLocfiles[lang][namespace].push({
        prefix: nested.join('.'),
        importer: loader as GenericImport
    });
}

const defaultLocale = 'en';
const languages: Record<string, string> = _languages;

type TranslationParams = {
    value?: string;
    formats?: string;
    limit?: number;
    service?: string;
};

const addPrefix = (content: LocalizationContent, prefix: string) => (
    prefix ? { [prefix]: content } : content
);

const config = {
    fallbackLocale: defaultLocale,
    translations: Object.keys(parsedLocfiles).reduce((obj, lang) => {
        languages[lang] ??= `${lang} (missing name)`;

        return {
            ...obj,
            [lang]: { languages }
        }
    }, {}),
    loaders: Object.entries(parsedLocfiles).map(([lang, namespaces]) => {
        return Object.entries(namespaces).map(([namespace, files]) => {
            return {
                locale: lang,
                namespace,
                // namespaces can't have dots in them, so files from subdirectories
                // (such as error/api.json) are a part of the parent's namespace
                loader: async () => Object.assign({}, ...await Promise.all(
                    files.map(async ({ prefix, importer }) => addPrefix(
                        (await importer()).default as LocalizationContent,
                        prefix
                    ))
                ))
            }
        });
    }).flat(),
    extensions: [stores] as const
} satisfies Config<[TranslationParams?]>;

export { defaultLocale };
export const {
    t, loading, locales, locale: INTERNAL_locale, translations,
    loadTranslations, addTranslations, setLocale, setRoute
} = new I18n(config);
