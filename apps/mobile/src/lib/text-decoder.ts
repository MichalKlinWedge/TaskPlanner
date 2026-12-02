/**
 * `TextDecoder` Hermesa zna tylko UTF-8 — polskie maile `.eml` (ISO-8859-2, Windows-1250) dekodowałyby się
 * błędnie w `postal-mime`. Globalny dekoder dostaje kodowania jednobajtowe z core (`withSingleByteDecoders`).
 * Ładowany po `polyfills.ts` (core potrzebuje już `crypto`), przed resztą aplikacji (`index.ts`).
 */
import { withSingleByteDecoders } from '@taskplanner/core';

const scope = globalThis as { TextDecoder?: typeof TextDecoder };
if (scope.TextDecoder) scope.TextDecoder = withSingleByteDecoders(scope.TextDecoder);
