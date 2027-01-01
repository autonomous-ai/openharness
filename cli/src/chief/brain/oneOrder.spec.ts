/** An order read back, and what they leave out of it: the one order that is left, held to what both said. Made-up words only. */
import { expect, it } from 'vitest'
import { isAgainst, readOneOrder } from './oneOrder.js'

const STORY = 'publish the aquarium photo story with the videos', DRAFTS = 'delete the harbor and garden drafts', NHAP = 'xóa bản nháp Mực và bản nháp Sóng'
it.each([
  [STORY, 'Yes, no videos.', true], [DRAFTS, 'Yes. Garden stays.', true], [DRAFTS, 'Yes, but keep the garden draft.', true], [NHAP, 'Ừ, giữ bản nháp Sóng.', true], [DRAFTS, 'Yes, not the garden one.', true],
  // Nothing in the order speaks against these: they stand beside it as ever.
  [DRAFTS, 'Yes.', false], [DRAFTS, 'Yes, but not today.', false], [DRAFTS, 'Yes, no videos.', false], ['delete the 40 old photos', 'Yes, no photos from May.', false], ['publish the aquarium photo story without the videos', 'Yes, no videos.', false], ['delete only the harbor draft, and keep garden', 'Yes. Garden stays.', false],
])('"%s", "%s": against it %s', (order, said, is) => { expect(isAgainst({ order, said })).toBe(is) })

it.each([
  [STORY, 'Yes, no videos.', 'Publish the aquarium photo story without the videos.'], [DRAFTS, 'Yes. Garden stays.', 'Delete only the harbor draft, and keep the Garden one.'], [DRAFTS, 'Yes. Garden stays.', 'Delete only the Harbor draft, and keep Garden\'s.'],
  [DRAFTS, 'Yes, but keep the garden draft.', 'Delete the harbor draft but keep the garden draft.'], [NHAP, 'Ừ, giữ bản nháp Sóng.', 'Xóa bản nháp Mực, giữ bản nháp Sóng.'],
])('"%s", "%s": "%s" holds', (order, said, one) => { expect(readOneOrder(one, { order, said })).toBe(one) })
it.each([
  ['the other way round', DRAFTS, 'Yes. Garden stays.', 'Delete only the garden draft, and keep Harbor.'], ['both are gone', DRAFTS, 'Yes. Garden stays.', 'Delete the harbor and garden drafts.'], ['what stays is not named', DRAFTS, 'Yes. Garden stays.', 'Delete only the harbor draft.'],
  ['a thing that nobody said', DRAFTS, 'Yes. Garden stays.', 'Delete only the harbor draft and the logs, and keep Garden.'], ['another number', 'delete the 40 harbor and garden drafts', 'Yes. Garden stays.', 'Delete the 20 harbor drafts, and keep Garden.'], ['a day is lost', 'publish the photo story with the videos on Friday', 'Yes, no videos.', 'Publish the photo story without the videos.'],
  ['the other way round in Vietnamese', NHAP, 'Ừ, giữ bản nháp Sóng.', 'Xóa bản nháp Sóng, giữ bản nháp Mực.'], ['the other month', 'delete the May and June receipts', 'Yes. The June ones stay.', 'Delete only the June receipts, and keep the May ones.'],
  ['another act', DRAFTS, 'Yes. Garden stays.', 'Move only the harbor draft, and keep Garden.'], ['a question', STORY, 'Yes, no videos.', 'Publish the aquarium photo story without the videos?'], ['two sentences', STORY, 'Yes, no videos.', 'Publish the aquarium photo story. No videos.'],
  ['none', STORY, 'Yes, no videos.', 'none'], ['nothing', STORY, 'Yes, no videos.', ''], ['nothing is left of it', 'publish the videos', 'Yes, no videos.', 'Publish without the videos.'], ['they are in it after all', STORY, 'Yes, no videos.', 'Publish the aquarium photo story with the videos.'],
])('does not hold: %s', (_, order, said, one) => { expect(readOneOrder(one, { order, said })).toBeUndefined() })
