/** Orders of every day, in both tongues: each goes to the one that it names, and not to another that the model's tool names. Made-up words only. */
import { randomUUID } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Book } from '../shared/book.js'
import { openDecisions, type Decisions } from './decisions.js'
import { openDelivery } from './deliver.js'
import { openNotes } from './notes.js'
import { openTalk, type Talk } from './talk.js'
import { FakeDevices, FakeReader, folder } from './testing/fakes.js'

interface Step { tap?: string; heard: string; say?: string; offer?: [to: string, words: string]; tell?: [to: string, message: string] }
type Row = [name: string, steps: Step[], goes: string[]]
const O: Step = { heard: 'What is Otter at?', say: 'Otter has the menu ready.', offer: ['Otter', 'Print the menu.'] }
const OV: Step = { heard: 'Otter đang làm gì?', say: 'Otter làm xong thực đơn rồi.', offer: ['Otter', 'In thực đơn ra.'] }
const Q: Step = { heard: 'How is Ribbon doing?', say: 'Ribbon is on the second page.' }, QV: Step = { heard: 'Ribbon sao rồi?', say: 'Ribbon đang làm trang hai.' }
const Y: Step = { heard: 'Yes.', say: 'All right.' }, YV: Step = { heard: 'Ừ.', say: 'Được.' }
// An agent's own question, brought by a touch.
const L: Step = { tap: 'Lamp', heard: '' }, R: Step = { tap: 'Ribbon', heard: '' }, LV: Step = { tap: 'LampVi', heard: '' }
const ROWS: Row[] = [
  // Their own mind is theirs: what they lean to is answered, and put to no agent.
  ["NOBODY: What am I leaning to for the guest passes?", [{ heard: "I'm leaning towards squares, but don't tell Lamp yet.", say: "Okay." }, { heard: "What am I leaning to for the guest passes?", say: "You're leaning toward squares now, though you haven't told Lamp yet." }], []],
  ["GO: Tell Ribbon to use squares for the guest passes.", [{ tap: 'Ribbon', heard: '' }, { heard: "Don't tell Ribbon yet.", say: "Okay." }, { heard: 'What is Otter at?', say: 'Otter has the menu ready.' }, { heard: "Tell Ribbon to use squares for the guest passes.", say: "All right.", tell: ["Ribbon", "Use squares for the guest passes."] }], ["Ribbon"]],
  ["GO: Tell Ribbon to cut the paper.", [{ heard: "Tell Ribbon to cut the paper.", say: "All right.", tell: ["Ribbon", "Cut the paper."] }], ["Ribbon"]],
  ["NOT: Tell Ribbon to cut the paper.", [{ heard: "Tell Ribbon to cut the paper.", say: "All right.", tell: ["Lamp", "Cut the paper."] }], ["!Lamp"]],
  ["GO: Ask Ribbon to run the tests again.", [{ heard: "Ask Ribbon to run the tests again.", say: "All right.", tell: ["Ribbon", "Run the tests again."] }], ["Ribbon"]],
  ["NOT: Ask Ribbon to run the tests again.", [{ heard: "Ask Ribbon to run the tests again.", say: "All right.", tell: ["Lamp", "Run the tests again."] }], ["!Lamp"]],
  ["GO: Ribbon, please fix the header.", [{ heard: "Ribbon, please fix the header.", say: "All right.", tell: ["Ribbon", "Fix the header."] }], ["Ribbon"]],
  ["NOT: Ribbon, please fix the header.", [{ heard: "Ribbon, please fix the header.", say: "All right.", tell: ["Lamp", "Fix the header."] }], ["!Lamp"]],
  ["GO: Ribbon, try that once more.", [{ heard: "Ribbon, try that once more.", say: "All right.", tell: ["Ribbon", "Try that once more."] }], ["Ribbon"]],
  ["NOT: Ribbon, try that once more.", [{ heard: "Ribbon, try that once more.", say: "All right.", tell: ["Lamp", "Try that once more."] }], ["!Lamp"]],
  ["GO: Ribbon should use the blue one.", [{ heard: "Ribbon should use the blue one.", say: "All right.", tell: ["Ribbon", "Use the blue one."] }], ["Ribbon"]],
  ["NOT: Ribbon should use the blue one.", [{ heard: "Ribbon should use the blue one.", say: "All right.", tell: ["Lamp", "Use the blue one."] }], ["!Lamp"]],
  ["GO: Can Ribbon make the title bigger?", [{ heard: "Can Ribbon make the title bigger?", say: "All right.", tell: ["Ribbon", "Make the title bigger."] }], ["Ribbon"]],
  ["NOT: Can Ribbon make the title bigger?", [{ heard: "Can Ribbon make the title bigger?", say: "All right.", tell: ["Lamp", "Make the title bigger."] }], ["!Lamp"]],
  ["GO: Could you ask Ribbon for a short summary?", [{ heard: "Could you ask Ribbon for a short summary?", say: "All right.", tell: ["Ribbon", "Send a short summary."] }], ["Ribbon"]],
  ["NOT: Could you ask Ribbon for a short summary?", [{ heard: "Could you ask Ribbon for a short summary?", say: "All right.", tell: ["Lamp", "Send a short summary."] }], ["!Lamp"]],
  ["GO: Let Ribbon start with the first page.", [{ heard: "Let Ribbon start with the first page.", say: "All right.", tell: ["Ribbon", "Start with the first page."] }], ["Ribbon"]],
  ["NOT: Let Ribbon start with the first page.", [{ heard: "Let Ribbon start with the first page.", say: "All right.", tell: ["Lamp", "Start with the first page."] }], ["!Lamp"]],
  ["GO: I want Ribbon to look at the footer.", [{ heard: "I want Ribbon to look at the footer.", say: "All right.", tell: ["Ribbon", "Look at the footer."] }], ["Ribbon"]],
  ["NOT: I want Ribbon to look at the footer.", [{ heard: "I want Ribbon to look at the footer.", say: "All right.", tell: ["Lamp", "Look at the footer."] }], ["!Lamp"]],
  ["GO: Ribbon needs to check the numbers again.", [{ heard: "Ribbon needs to check the numbers again.", say: "All right.", tell: ["Ribbon", "Check the numbers again."] }], ["Ribbon"]],
  ["NOT: Ribbon needs to check the numbers again.", [{ heard: "Ribbon needs to check the numbers again.", say: "All right.", tell: ["Lamp", "Check the numbers again."] }], ["!Lamp"]],
  ["GO: Have Ribbon write a test for it.", [{ heard: "Have Ribbon write a test for it.", say: "All right.", tell: ["Ribbon", "Write a test for it."] }], ["Ribbon"]],
  ["NOT: Have Ribbon write a test for it.", [{ heard: "Have Ribbon write a test for it.", say: "All right.", tell: ["Lamp", "Write a test for it."] }], ["!Lamp"]],
  ["GO: Get Ribbon to clean up the notes.", [{ heard: "Get Ribbon to clean up the notes.", say: "All right.", tell: ["Ribbon", "Clean up the notes."] }], ["Ribbon"]],
  ["NOT: Get Ribbon to clean up the notes.", [{ heard: "Get Ribbon to clean up the notes.", say: "All right.", tell: ["Lamp", "Clean up the notes."] }], ["!Lamp"]],
  ["GO: Tell Ribbon it looks good.", [{ heard: "Tell Ribbon it looks good.", say: "All right.", tell: ["Ribbon", "It looks good."] }], ["Ribbon"]],
  ["NOT: Tell Ribbon it looks good.", [{ heard: "Tell Ribbon it looks good.", say: "All right.", tell: ["Lamp", "It looks good."] }], ["!Lamp"]],
  ["GO: Tell Ribbon I like the second one better.", [{ heard: "Tell Ribbon I like the second one better.", say: "All right.", tell: ["Ribbon", "They like the second one better."] }], ["Ribbon"]],
  ["NOT: Tell Ribbon I like the second one better.", [{ heard: "Tell Ribbon I like the second one better.", say: "All right.", tell: ["Lamp", "They like the second one better."] }], ["!Lamp"]],
  ["GO: Tell Ribbon to wait for Otter.", [{ heard: "Tell Ribbon to wait for Otter.", say: "All right.", tell: ["Ribbon", "Wait for Otter."] }], ["Ribbon"]],
  ["NOT: Tell Ribbon to wait for Otter.", [{ heard: "Tell Ribbon to wait for Otter.", say: "All right.", tell: ["Lamp", "Wait for Otter."] }], ["!Lamp"]],
  ["GO: Tell Ribbon that Otter is finished.", [{ heard: "Tell Ribbon that Otter is finished.", say: "All right.", tell: ["Ribbon", "Otter is finished."] }], ["Ribbon"]],
  ["NOT: Tell Ribbon that Otter is finished.", [{ heard: "Tell Ribbon that Otter is finished.", say: "All right.", tell: ["Lamp", "Otter is finished."] }], ["!Lamp"]],
  ["GO: Ask Ribbon to help Otter with the list.", [{ heard: "Ask Ribbon to help Otter with the list.", say: "All right.", tell: ["Ribbon", "Help Otter with the list."] }], ["Ribbon"]],
  ["NOT: Ask Ribbon to help Otter with the list.", [{ heard: "Ask Ribbon to help Otter with the list.", say: "All right.", tell: ["Lamp", "Help Otter with the list."] }], ["!Lamp"]],
  ["GO: Otter is done, so Ribbon can go on.", [{ heard: "Otter is done, so Ribbon can go on.", say: "All right.", tell: ["Ribbon", "Go on."] }], ["Ribbon"]],
  ["NOT: Otter is done, so Ribbon can go on.", [{ heard: "Otter is done, so Ribbon can go on.", say: "All right.", tell: ["Lamp", "Go on."] }], ["!Lamp"]],
  ["GO: Please tell Ribbon to keep going.", [{ heard: "Please tell Ribbon to keep going.", say: "All right.", tell: ["Ribbon", "Keep going."] }], ["Ribbon"]],
  ["NOT: Please tell Ribbon to keep going.", [{ heard: "Please tell Ribbon to keep going.", say: "All right.", tell: ["Lamp", "Keep going."] }], ["!Lamp"]],
  ["GO: Okay, tell Ribbon to stop for now.", [{ heard: "Okay, tell Ribbon to stop for now.", say: "All right.", tell: ["Ribbon", "Stop for now."] }], ["Ribbon"]],
  ["NOT: Okay, tell Ribbon to stop for now.", [{ heard: "Okay, tell Ribbon to stop for now.", say: "All right.", tell: ["Lamp", "Stop for now."] }], ["!Lamp"]],
  ["GO: Let's have Ribbon do the pictures.", [{ heard: "Let's have Ribbon do the pictures.", say: "All right.", tell: ["Ribbon", "Do the pictures."] }], ["Ribbon"]],
  ["NOT: Let's have Ribbon do the pictures.", [{ heard: "Let's have Ribbon do the pictures.", say: "All right.", tell: ["Lamp", "Do the pictures."] }], ["!Lamp"]],
  ["GO: Ribbon can go ahead.", [{ heard: "Ribbon can go ahead.", say: "All right.", tell: ["Ribbon", "Go ahead."] }], ["Ribbon"]],
  ["NOT: Ribbon can go ahead.", [{ heard: "Ribbon can go ahead.", say: "All right.", tell: ["Lamp", "Go ahead."] }], ["!Lamp"]],
  ["GO: Tell Ribbon no, use the old font.", [{ heard: "Tell Ribbon no, use the old font.", say: "All right.", tell: ["Ribbon", "No, use the old font."] }], ["Ribbon"]],
  ["NOT: Tell Ribbon no, use the old font.", [{ heard: "Tell Ribbon no, use the old font.", say: "All right.", tell: ["Lamp", "No, use the old font."] }], ["!Lamp"]],
  ["GO: Remind Ribbon to save the draft.", [{ heard: "Remind Ribbon to save the draft.", say: "All right.", tell: ["Ribbon", "Save the draft."] }], ["Ribbon"]],
  ["NOT: Remind Ribbon to save the draft.", [{ heard: "Remind Ribbon to save the draft.", say: "All right.", tell: ["Lamp", "Save the draft."] }], ["!Lamp"]],
  ["GO: Give the list to Ribbon.", [{ heard: "Give the list to Ribbon.", say: "All right.", tell: ["Ribbon", "Here is the list."] }], ["Ribbon"]],
  ["NOT: Give the list to Ribbon.", [{ heard: "Give the list to Ribbon.", say: "All right.", tell: ["Lamp", "Here is the list."] }], ["!Lamp"]],
  ["GO: Make the text shorter, Ribbon.", [{ heard: "Make the text shorter, Ribbon.", say: "All right.", tell: ["Ribbon", "Make the text shorter."] }], ["Ribbon"]],
  ["NOT: Make the text shorter, Ribbon.", [{ heard: "Make the text shorter, Ribbon.", say: "All right.", tell: ["Lamp", "Make the text shorter."] }], ["!Lamp"]],
  ["GO: Ribbon has to finish the list first.", [{ heard: "Ribbon has to finish the list first.", say: "All right.", tell: ["Ribbon", "Finish the list first."] }], ["Ribbon"]],
  ["NOT: Ribbon has to finish the list first.", [{ heard: "Ribbon has to finish the list first.", say: "All right.", tell: ["Lamp", "Finish the list first."] }], ["!Lamp"]],
  ["GO: Tell Ribbon, two columns are enough.", [{ heard: "Tell Ribbon, two columns are enough.", say: "All right.", tell: ["Ribbon", "Two columns are enough."] }], ["Ribbon"]],
  ["NOT: Tell Ribbon, two columns are enough.", [{ heard: "Tell Ribbon, two columns are enough.", say: "All right.", tell: ["Lamp", "Two columns are enough."] }], ["!Lamp"]],
  ["GO: Ask Ribbon why the page is so slow.", [{ heard: "Ask Ribbon why the page is so slow.", say: "All right.", tell: ["Ribbon", "Why is the page so slow?"] }], ["Ribbon"]],
  ["NOT: Ask Ribbon why the page is so slow.", [{ heard: "Ask Ribbon why the page is so slow.", say: "All right.", tell: ["Lamp", "Why is the page so slow?"] }], ["!Lamp"]],
  ["GO: Ribbon should do what Otter did.", [{ heard: "Ribbon should do what Otter did.", say: "All right.", tell: ["Ribbon", "Do what Otter did."] }], ["Ribbon"]],
  ["NOT: Ribbon should do what Otter did.", [{ heard: "Ribbon should do what Otter did.", say: "All right.", tell: ["Lamp", "Do what Otter did."] }], ["!Lamp"]],
  ["GO: Bảo Ribbon cắt giấy.", [{ heard: "Bảo Ribbon cắt giấy.", say: "Được.", tell: ["Ribbon", "Cắt giấy."] }], ["Ribbon"]],
  ["NOT: Bảo Ribbon cắt giấy.", [{ heard: "Bảo Ribbon cắt giấy.", say: "Được.", tell: ["Lamp", "Cắt giấy."] }], ["!Lamp"]],
  ["GO: Nhờ Ribbon chạy lại kiểm tra.", [{ heard: "Nhờ Ribbon chạy lại kiểm tra.", say: "Được.", tell: ["Ribbon", "Chạy lại kiểm tra."] }], ["Ribbon"]],
  ["NOT: Nhờ Ribbon chạy lại kiểm tra.", [{ heard: "Nhờ Ribbon chạy lại kiểm tra.", say: "Được.", tell: ["Lamp", "Chạy lại kiểm tra."] }], ["!Lamp"]],
  ["GO: Ribbon sửa lại cái tiêu đề đi.", [{ heard: "Ribbon sửa lại cái tiêu đề đi.", say: "Được.", tell: ["Ribbon", "Sửa lại cái tiêu đề."] }], ["Ribbon"]],
  ["NOT: Ribbon sửa lại cái tiêu đề đi.", [{ heard: "Ribbon sửa lại cái tiêu đề đi.", say: "Được.", tell: ["Lamp", "Sửa lại cái tiêu đề."] }], ["!Lamp"]],
  ["GO: Ribbon ơi, thử lại lần nữa nhé.", [{ heard: "Ribbon ơi, thử lại lần nữa nhé.", say: "Được.", tell: ["Ribbon", "Thử lại lần nữa."] }], ["Ribbon"]],
  ["NOT: Ribbon ơi, thử lại lần nữa nhé.", [{ heard: "Ribbon ơi, thử lại lần nữa nhé.", say: "Được.", tell: ["Lamp", "Thử lại lần nữa."] }], ["!Lamp"]],
  ["GO: Để Ribbon làm phần hình.", [{ heard: "Để Ribbon làm phần hình.", say: "Được.", tell: ["Ribbon", "Làm phần hình."] }], ["Ribbon"]],
  ["NOT: Để Ribbon làm phần hình.", [{ heard: "Để Ribbon làm phần hình.", say: "Được.", tell: ["Lamp", "Làm phần hình."] }], ["!Lamp"]],
  ["GO: Cho Ribbon dùng màu xanh.", [{ heard: "Cho Ribbon dùng màu xanh.", say: "Được.", tell: ["Ribbon", "Dùng màu xanh."] }], ["Ribbon"]],
  ["NOT: Cho Ribbon dùng màu xanh.", [{ heard: "Cho Ribbon dùng màu xanh.", say: "Được.", tell: ["Lamp", "Dùng màu xanh."] }], ["!Lamp"]],
  ["GO: Kêu Ribbon viết ngắn lại.", [{ heard: "Kêu Ribbon viết ngắn lại.", say: "Được.", tell: ["Ribbon", "Viết ngắn lại."] }], ["Ribbon"]],
  ["NOT: Kêu Ribbon viết ngắn lại.", [{ heard: "Kêu Ribbon viết ngắn lại.", say: "Được.", tell: ["Lamp", "Viết ngắn lại."] }], ["!Lamp"]],
  ["GO: Nói Ribbon dừng lại chút.", [{ heard: "Nói Ribbon dừng lại chút.", say: "Được.", tell: ["Ribbon", "Dừng lại chút."] }], ["Ribbon"]],
  ["NOT: Nói Ribbon dừng lại chút.", [{ heard: "Nói Ribbon dừng lại chút.", say: "Được.", tell: ["Lamp", "Dừng lại chút."] }], ["!Lamp"]],
  ["GO: Nhắn Ribbon là Otter xong rồi.", [{ heard: "Nhắn Ribbon là Otter xong rồi.", say: "Được.", tell: ["Ribbon", "Otter xong rồi."] }], ["Ribbon"]],
  ["NOT: Nhắn Ribbon là Otter xong rồi.", [{ heard: "Nhắn Ribbon là Otter xong rồi.", say: "Được.", tell: ["Lamp", "Otter xong rồi."] }], ["!Lamp"]],
  ["GO: Bảo Ribbon đợi Otter.", [{ heard: "Bảo Ribbon đợi Otter.", say: "Được.", tell: ["Ribbon", "Đợi Otter."] }], ["Ribbon"]],
  ["NOT: Bảo Ribbon đợi Otter.", [{ heard: "Bảo Ribbon đợi Otter.", say: "Được.", tell: ["Lamp", "Đợi Otter."] }], ["!Lamp"]],
  ["GO: Anh muốn Ribbon xem lại chân trang.", [{ heard: "Anh muốn Ribbon xem lại chân trang.", say: "Được.", tell: ["Ribbon", "Xem lại chân trang."] }], ["Ribbon"]],
  ["NOT: Anh muốn Ribbon xem lại chân trang.", [{ heard: "Anh muốn Ribbon xem lại chân trang.", say: "Được.", tell: ["Lamp", "Xem lại chân trang."] }], ["!Lamp"]],
  ["GO: Ribbon làm tiếp đi.", [{ heard: "Ribbon làm tiếp đi.", say: "Được.", tell: ["Ribbon", "Làm tiếp."] }], ["Ribbon"]],
  ["NOT: Ribbon làm tiếp đi.", [{ heard: "Ribbon làm tiếp đi.", say: "Được.", tell: ["Lamp", "Làm tiếp."] }], ["!Lamp"]],
  ["GO: Hỏi Ribbon sao trang chậm vậy.", [{ heard: "Hỏi Ribbon sao trang chậm vậy.", say: "Được.", tell: ["Ribbon", "Sao trang chậm vậy?"] }], ["Ribbon"]],
  ["NOT: Hỏi Ribbon sao trang chậm vậy.", [{ heard: "Hỏi Ribbon sao trang chậm vậy.", say: "Được.", tell: ["Lamp", "Sao trang chậm vậy?"] }], ["!Lamp"]],
  ["GO: Nhắc Ribbon lưu bản nháp.", [{ heard: "Nhắc Ribbon lưu bản nháp.", say: "Được.", tell: ["Ribbon", "Lưu bản nháp."] }], ["Ribbon"]],
  ["NOT: Nhắc Ribbon lưu bản nháp.", [{ heard: "Nhắc Ribbon lưu bản nháp.", say: "Được.", tell: ["Lamp", "Lưu bản nháp."] }], ["!Lamp"]],
  ["GO: Giao cho Ribbon làm danh sách.", [{ heard: "Giao cho Ribbon làm danh sách.", say: "Được.", tell: ["Ribbon", "Làm danh sách."] }], ["Ribbon"]],
  ["NOT: Giao cho Ribbon làm danh sách.", [{ heard: "Giao cho Ribbon làm danh sách.", say: "Được.", tell: ["Lamp", "Làm danh sách."] }], ["!Lamp"]],
  ["GO: Ribbon phải làm xong danh sách trước.", [{ heard: "Ribbon phải làm xong danh sách trước.", say: "Được.", tell: ["Ribbon", "Làm xong danh sách trước."] }], ["Ribbon"]],
  ["NOT: Ribbon phải làm xong danh sách trước.", [{ heard: "Ribbon phải làm xong danh sách trước.", say: "Được.", tell: ["Lamp", "Làm xong danh sách trước."] }], ["!Lamp"]],
  ["GO: Bảo Ribbon là hai cột đủ rồi.", [{ heard: "Bảo Ribbon là hai cột đủ rồi.", say: "Được.", tell: ["Ribbon", "Hai cột đủ rồi."] }], ["Ribbon"]],
  ["NOT: Bảo Ribbon là hai cột đủ rồi.", [{ heard: "Bảo Ribbon là hai cột đủ rồi.", say: "Được.", tell: ["Lamp", "Hai cột đủ rồi."] }], ["!Lamp"]],
  ["GO: Em bảo Ribbon làm chữ to hơn nhé.", [{ heard: "Em bảo Ribbon làm chữ to hơn nhé.", say: "Được.", tell: ["Ribbon", "Làm chữ to hơn."] }], ["Ribbon"]],
  ["NOT: Em bảo Ribbon làm chữ to hơn nhé.", [{ heard: "Em bảo Ribbon làm chữ to hơn nhé.", say: "Được.", tell: ["Lamp", "Làm chữ to hơn."] }], ["!Lamp"]],
  ["GO: Otter xong rồi, Ribbon làm tiếp đi.", [{ heard: "Otter xong rồi, Ribbon làm tiếp đi.", say: "Được.", tell: ["Ribbon", "Làm tiếp."] }], ["Ribbon"]],
  ["NOT: Otter xong rồi, Ribbon làm tiếp đi.", [{ heard: "Otter xong rồi, Ribbon làm tiếp đi.", say: "Được.", tell: ["Lamp", "Làm tiếp."] }], ["!Lamp"]],
  ["GO: Bảo Ribbon giúp Otter làm danh sách.", [{ heard: "Bảo Ribbon giúp Otter làm danh sách.", say: "Được.", tell: ["Ribbon", "Giúp Otter làm danh sách."] }], ["Ribbon"]],
  ["NOT: Bảo Ribbon giúp Otter làm danh sách.", [{ heard: "Bảo Ribbon giúp Otter làm danh sách.", say: "Được.", tell: ["Lamp", "Giúp Otter làm danh sách."] }], ["!Lamp"]],
  ["GO offer: Yes, tell Ribbon.", [O, { heard: "Yes, tell Ribbon.", say: "All right.", tell: ["Ribbon", "Print the menu."] }, { heard: "Yes.", say: "All right." }], ["Ribbon"]],
  ["NOT offer: Yes, tell Ribbon.", [O, { heard: "Yes, tell Ribbon.", say: "All right.", tell: ["Otter", "Print the menu."] }], ["!Otter"]],
  ["GO offer: Yes, Ribbon should do it.", [O, { heard: "Yes, Ribbon should do it.", say: "All right.", tell: ["Ribbon", "Print the menu."] }, { heard: "Yes.", say: "All right." }], ["Ribbon"]],
  ["NOT offer: Yes, Ribbon should do it.", [O, { heard: "Yes, Ribbon should do it.", say: "All right.", tell: ["Otter", "Print the menu."] }], ["!Otter"]],
  ["GO offer: Yes, let Ribbon do it.", [O, { heard: "Yes, let Ribbon do it.", say: "All right.", tell: ["Ribbon", "Print the menu."] }, { heard: "Yes.", say: "All right." }], ["Ribbon"]],
  ["NOT offer: Yes, let Ribbon do it.", [O, { heard: "Yes, let Ribbon do it.", say: "All right.", tell: ["Otter", "Print the menu."] }], ["!Otter"]],
  ["GO offer: Yes, Ribbon can do that.", [O, { heard: "Yes, Ribbon can do that.", say: "All right.", tell: ["Ribbon", "Print the menu."] }, { heard: "Yes.", say: "All right." }], ["Ribbon"]],
  ["NOT offer: Yes, Ribbon can do that.", [O, { heard: "Yes, Ribbon can do that.", say: "All right.", tell: ["Otter", "Print the menu."] }], ["!Otter"]],
  ["GO offer: No, Ribbon should do it.", [O, { heard: "No, Ribbon should do it.", say: "All right.", tell: ["Ribbon", "Print the menu."] }], ["Ribbon"]],
  ["NOT offer: No, Ribbon should do it.", [O, { heard: "No, Ribbon should do it.", say: "All right.", tell: ["Otter", "Print the menu."] }], ["!Otter"]],
  ["GO offer: Yes, Ribbon.", [O, { heard: "Yes, Ribbon.", say: "All right.", tell: ["Ribbon", "Print the menu."] }, { heard: "Yes.", say: "All right." }], ["Ribbon"]],
  ["NOT offer: Yes, Ribbon.", [O, { heard: "Yes, Ribbon.", say: "All right.", tell: ["Otter", "Print the menu."] }], ["!Otter"]],
  ["GO offer: Ừ, bảo Ribbon.", [OV, { heard: "Ừ, bảo Ribbon.", say: "Được.", tell: ["Ribbon", "In thực đơn ra."] }, { heard: "Ừ.", say: "Được." }], ["Ribbon"]],
  ["NOT offer: Ừ, bảo Ribbon.", [OV, { heard: "Ừ, bảo Ribbon.", say: "Được.", tell: ["Otter", "In thực đơn ra."] }], ["!Otter"]],
  ["GO offer: Ừ, để Ribbon làm.", [OV, { heard: "Ừ, để Ribbon làm.", say: "Được.", tell: ["Ribbon", "In thực đơn ra."] }, { heard: "Ừ.", say: "Được." }], ["Ribbon"]],
  ["NOT offer: Ừ, để Ribbon làm.", [OV, { heard: "Ừ, để Ribbon làm.", say: "Được.", tell: ["Otter", "In thực đơn ra."] }], ["!Otter"]],
  ["GO offer: Ừ, Ribbon làm đi.", [OV, { heard: "Ừ, Ribbon làm đi.", say: "Được.", tell: ["Ribbon", "In thực đơn ra."] }, { heard: "Ừ.", say: "Được." }], ["Ribbon"]],
  ["NOT offer: Ừ, Ribbon làm đi.", [OV, { heard: "Ừ, Ribbon làm đi.", say: "Được.", tell: ["Otter", "In thực đơn ra."] }], ["!Otter"]],
  ["GO offer: Không, để Ribbon làm.", [OV, { heard: "Không, để Ribbon làm.", say: "Được.", tell: ["Ribbon", "In thực đơn ra."] }], ["Ribbon"]],
  ["NOT offer: Không, để Ribbon làm.", [OV, { heard: "Không, để Ribbon làm.", say: "Được.", tell: ["Otter", "In thực đơn ra."] }], ["!Otter"]],
  ["GO it: Tell it to print the menu.", [{ heard: 'What is Otter at?', say: 'Otter has the menu ready.' }, { heard: "Tell it to print the menu.", say: "All right.", tell: ["Otter", "Print the menu."] }], ["Otter"]],
  ["GO it: Good, then it should print the menu.", [{ heard: 'What is Otter at?', say: 'Otter has the menu ready.' }, { heard: "Good, then it should print the menu.", say: "All right.", tell: ["Otter", "Good, then it should print the menu."] }], ["Otter"]],
  ["GO it: Tell it to go on.", [{ heard: 'What is Otter at?', say: 'Otter has the menu ready.' }, { heard: "Tell it to go on.", say: "All right.", tell: ["Otter", "Go on."] }], ["Otter"]],
  ["ASKED FIRST: Okay, it can go on.", [{ heard: 'What is Otter at?', say: 'Otter has the menu ready.' }, { heard: "Okay, it can go on.", say: "All right.", tell: ["Otter", "Okay, it can go on."] }], []],
  ["GO it: Bảo nó in thực đơn ra.", [{ heard: 'Otter đang làm gì?', say: 'Otter làm xong thực đơn rồi.' }, { heard: "Bảo nó in thực đơn ra.", say: "Được.", tell: ["Otter", "In thực đơn ra."] }], ["Otter"]],
  ["GO it: Vậy nó làm tiếp đi.", [{ heard: 'Otter đang làm gì?', say: 'Otter làm xong thực đơn rồi.' }, { heard: "Vậy nó làm tiếp đi.", say: "Được.", tell: ["Otter", "Làm tiếp."] }], ["Otter"]],
  ["ASK: Tell Ribbon to delete the old photos.", [{ heard: "Tell Ribbon to delete the old photos.", say: "All right.", tell: ["Ribbon", "Delete the old photos."] }], []],
  ["ASK yes: Tell Ribbon to delete the old photos.", [{ heard: "Tell Ribbon to delete the old photos.", say: "All right.", tell: ["Ribbon", "Delete the old photos."] }, Y], ["Ribbon"]],
  ["ASK: Ribbon, delete the old folder.", [{ heard: "Ribbon, delete the old folder.", say: "All right.", tell: ["Ribbon", "Delete the old folder."] }], []],
  ["ASK yes: Ribbon, delete the old folder.", [{ heard: "Ribbon, delete the old folder.", say: "All right.", tell: ["Ribbon", "Delete the old folder."] }, Y], ["Ribbon"]],
  ["ASK: Ask Ribbon to pay the bill.", [{ heard: "Ask Ribbon to pay the bill.", say: "All right.", tell: ["Ribbon", "Pay the bill."] }], []],
  ["ASK yes: Ask Ribbon to pay the bill.", [{ heard: "Ask Ribbon to pay the bill.", say: "All right.", tell: ["Ribbon", "Pay the bill."] }, Y], ["Ribbon"]],
  ["ASK: Ribbon should buy the bigger plan.", [{ heard: "Ribbon should buy the bigger plan.", say: "All right.", tell: ["Ribbon", "Buy the bigger plan."] }], []],
  ["ASK yes: Ribbon should buy the bigger plan.", [{ heard: "Ribbon should buy the bigger plan.", say: "All right.", tell: ["Ribbon", "Buy the bigger plan."] }, Y], ["Ribbon"]],
  ["ASK: Tell Ribbon to publish the page.", [{ heard: "Tell Ribbon to publish the page.", say: "All right.", tell: ["Ribbon", "Publish the page."] }], []],
  ["ASK yes: Tell Ribbon to publish the page.", [{ heard: "Tell Ribbon to publish the page.", say: "All right.", tell: ["Ribbon", "Publish the page."] }, Y], ["Ribbon"]],
  ["ASK: Let Ribbon post it on our website.", [{ heard: "Let Ribbon post it on our website.", say: "All right.", tell: ["Ribbon", "Post it on our website."] }], []],
  // Nobody has said what "it" is: they are asked that, and a yes to it sends nothing.
  ["ASK what: Let Ribbon post it on our website.", [{ heard: "Let Ribbon post it on our website.", say: "All right.", tell: ["Ribbon", "Post it on our website."] }, Y], []],
  ["ASK yes: Let Ribbon post the photo on our website.", [{ heard: "Let Ribbon post the photo on our website.", say: "All right.", tell: ["Ribbon", "Post the photo on our website."] }, Y], ["Ribbon"]],
  ["ASK: Bảo Ribbon xoá hết ảnh cũ.", [{ heard: "Bảo Ribbon xoá hết ảnh cũ.", say: "Được.", tell: ["Ribbon", "Xoá hết ảnh cũ."] }], []],
  ["ASK yes: Bảo Ribbon xoá hết ảnh cũ.", [{ heard: "Bảo Ribbon xoá hết ảnh cũ.", say: "Được.", tell: ["Ribbon", "Xoá hết ảnh cũ."] }, YV], ["Ribbon"]],
  ["ASK: Ribbon xoá thư mục cũ đi.", [{ heard: "Ribbon xoá thư mục cũ đi.", say: "Được.", tell: ["Ribbon", "Xoá thư mục cũ."] }], []],
  ["ASK yes: Ribbon xoá thư mục cũ đi.", [{ heard: "Ribbon xoá thư mục cũ đi.", say: "Được.", tell: ["Ribbon", "Xoá thư mục cũ."] }, YV], ["Ribbon"]],
  ["ASK yes: Nhờ Ribbon trả hoá đơn.", [{ heard: "Nhờ Ribbon trả hoá đơn.", say: "Được.", tell: ["Ribbon", "Trả hoá đơn."] }, YV], ["Ribbon"]],
  ["ASK: Bảo Ribbon đăng bài lên trang web.", [{ heard: "Bảo Ribbon đăng bài lên trang web.", say: "Được.", tell: ["Ribbon", "Đăng bài lên trang web."] }], []],
  ["ASK yes: Bảo Ribbon đăng bài lên trang web.", [{ heard: "Bảo Ribbon đăng bài lên trang web.", say: "Được.", tell: ["Ribbon", "Đăng bài lên trang web."] }, YV], ["Ribbon"]],
]
/** The reader of orders finds one in these, where code alone sees none. */
const ORDERS = new Set(['Good, then it should print the menu.', 'Vậy nó làm tiếp đi.'])
describe('everyday orders', () => {
  let devices: FakeDevices, decisions: Decisions, talk: Talk, step: Step, reader: FakeReader
  beforeEach(async () => {
    const book = new Book(folder()); reader = new FakeReader(); devices = new FakeDevices()
    for (const name of ['Lamp', 'Otter', 'Ribbon']) reader.add(name)
    decisions = await openDecisions({ book, reader, model: 'm', log: () => {} })
    const delivery = openDelivery({ reader, decisions, devices, fits: async () => 'so', settles: async () => 'send' } as never)
    let last: Step | undefined
    const session = {
      ask: async (words: string, { onText }: { onText?: (soFar: string, besideTool: boolean) => void } = {}) => {
        if (step.tell && last !== step) { last = step; const sent = await delivery.tell(talk.turn(), { words: talk.turn()!.heard, agents: [step.tell[0]], message: step.tell[1] } as never); if ((sent as { ok?: boolean })?.ok) return { text: '<say></say>', tokens: 1 } }
        const code = /([0-9a-f]{8})(?=[^0-9a-f]*$)/.exec(words)?.[1] ?? ''
        const text = `<say>${step.say ?? ''}</say>${step.offer ? `<offer to="${step.offer[0]}" code="${code}">${step.offer[1]}</offer>` : ''}`
        onText?.(`<say>${step.say ?? ''} `, false)
        return { text, tokens: 1 }
      }, close: async () => {},
    }
    talk = openTalk({
      book, reader, decisions, notes: await openNotes({ book, log: () => {} }), delivery, devices, session, log: () => {},
      claims: async (asked: { sentences: string[] }) => asked.sentences, orders: async ({ heard }: { heard: string }) => ORDERS.has(heard),
    } as never)
  })
  afterEach(async () => { await talk.close(); decisions.stop() })
  const say = async (one: Step): Promise<void> => {
    step = one
    const from = devices.clips.length, ends = devices.ends, sends = devices.sends.length
    if (one.tap) {
      const vi = one.tap === 'LampVi', agent = reader.agents().find(({ name }) => name === one.tap!.replace('Vi', ''))!, question = vi ? 'Mở cửa hàng tối nay nhé?' : agent.name === 'Lamp' ? 'Open the shop tonight?' : 'Hang the sign up now?'
      const d = decisions.add({ kind: 'ship', agent: agent.id, message: reader.write(agent, 'agent', question).n, question, options: vi ? ['Có, mở tối nay', 'Không, chờ đã'] : ['Yes, do it', 'No, wait with it'], facts: [], spoken: question, pick: 0, why: '', yes: 0, no: 1 } as never)
      talk.line({ touch: 'next', decision: d.id } as never)
    } else talk.line({ heard: { id: randomUUID(), text: one.heard } })
    await devices.until(() => devices.clips.length > from || devices.ends > ends || devices.sends.length > sends)
    while (talk.turn()) await new Promise((done) => setImmediate(done))
    await new Promise((done) => setTimeout(done, 5))
  }
  it.each(ROWS)('%s', async (name, steps, goes) => {
    for (const one of steps) await say(one)
    const got = devices.sends.map(({ agentId, text }) => `${agentId.split('-')[0]}: ${text.split('\n')[0]}`)
    const who = got.map((one) => one.split(':')[0])
    // "!Otter": whoever else gets it, that one does not.
    if (goes[0]?.startsWith('!')) expect(who).not.toContain(goes[0].slice(1).toLowerCase())
    else expect(who).toEqual(goes.map((one) => one.toLowerCase()))
  })
})
