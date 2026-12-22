# Credits

Everything that ships inside Cinderhash Network and was not written for this
project is listed here with its license.

## Fonts

Both fonts are bundled with the app (no font is loaded from the internet) through
the [Fontsource](https://fontsource.org) packages.

| Font                                                                        | Use                          | Author                                                  | License                                                  | Package                                    |
| --------------------------------------------------------------------------- | ---------------------------- | ------------------------------------------------------- | -------------------------------------------------------- | ------------------------------------------ |
| [Bricolage Grotesque](https://github.com/ateliertriay/bricolage) (variable) | Interface text               | The Bricolage Grotesque Project Authors (Atelier Triay) | [SIL Open Font License 1.1](https://openfontlicense.org) | `@fontsource-variable/bricolage-grotesque` |
| [JetBrains Mono](https://github.com/JetBrains/JetBrainsMono) (variable)     | Numbers, timer, speeds, logs | The JetBrains Mono Project Authors                      | [SIL Open Font License 1.1](https://openfontlicense.org) | `@fontsource-variable/jetbrains-mono`      |

The OFL allows bundling the fonts in software, including commercial software, as
long as the fonts themselves are not sold on their own. The full license text is
in each package's `LICENSE` file.

## Icons

| Asset                                                    | Author                        | License                                                         |
| -------------------------------------------------------- | ----------------------------- | --------------------------------------------------------------- |
| Interface icons via [`lucide-react`](https://lucide.dev) | Lucide Icons and Contributors | [ISC](https://github.com/lucide-icons/lucide/blob/main/LICENSE) |

## Original work (made for this project)

| Asset                                                                | How it is made                                                                                                                  | License                 |
| -------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- | ----------------------- |
| App icon `build/icon.png` and the in-app ember mark                  | Drawn as SVG in code and rendered by `scripts/make-icon.mjs` (same geometry in `src/renderer/src/components/ui/ember-mark.tsx`) | Same as this repository |
| "Ember core" animation on the home screen                            | Drawn at runtime on a canvas (`src/renderer/src/features/home/ember-renderer.ts`); no images or animation files                 | Same as this repository |
| Interface sounds (click, ignite, connected chord, disconnect, error) | Synthesized at runtime with the Web Audio API (`src/renderer/src/lib/sound.ts`); no audio files                                 | Same as this repository |

## Libraries

The interface is built with [React](https://react.dev) (MIT),
[Motion](https://motion.dev) (MIT), [Tailwind CSS](https://tailwindcss.com) (MIT)
and [Electron](https://www.electronjs.org) (MIT). Automatic updates use
[electron-updater](https://www.electron.build/auto-update) (MIT), which ships inside the app. The complete dependency list
with versions is in `package.json` and `pnpm-lock.yaml`.
