import { TOURS_BATCH1_EN } from './tours-batch1.en';
import { TOURS_BATCH2_EN } from './tours-batch2.en';
import { TOURS_BATCH3_EN } from './tours-batch3.en';
import { TOURS_BATCH4_EN } from './tours-batch4.en';

/**
 * Lazy-loaded English translations for all 131 standalone Academy tours (Phase 4b).
 * Loaded dynamically only when a tour runs in English so the main app bundle stays small.
 */
export const TOURS_EN: Record<string, string> = {
  ...TOURS_BATCH1_EN,
  ...TOURS_BATCH2_EN,
  ...TOURS_BATCH3_EN,
  ...TOURS_BATCH4_EN,
};
