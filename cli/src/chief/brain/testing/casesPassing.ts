/**
 * Made-up projects for what is said of one in passing (passing.ts), as a page has them: with a thing that is stuck, a day that
 * is near, only what comes next, words of those who build it, ids and numbers, and lines that wait for the person. Each point
 * with the minutes since it was written.
 */
export interface PassingCase { project: string; points: Array<[text: string, ago: number]> }

export const PASSING: PassingCase[] = [
  { project: 'Shop', points: [['The new menu page is live', 5], ['Next: photos of the cakes', 5]] },
  { project: 'Billing', points: [['Card payments fail on phones since noon, on computers they work', 25], ['Stuck: the cause is not known', 25]] },
  { project: 'Bakery plan', points: [['The plan has to be with the bank by Thursday', 40], ['The sales part is written', 40], ['Next: the costs of the second oven', 38]] },
  { project: 'Garden', points: [['The plant list is in order again', 55]] },
  { project: 'Reading club', points: [['41 of the 50 letters are translated', 12], ['Next: the last nine, then a read-through by someone who speaks it', 12]] },
  { project: 'Choir site', points: [['Merged the concert calendar into main, 212 specs green', 18], ['The calendar shows the next three concerts', 18], ['Next: tickets', 18]] },
  { project: 'Wall clock', points: [['Stuck: the chime stops after two minutes on battery, the maker of the part does not answer', 90], ['The new face is printed', 200]] },
  { project: 'Timetable', points: [['Two agents work on the same page; the second one waits', 33], ['Next: one of them starts again from the other\'s work', 30]] },
  { project: 'Tasting menu', points: [['Waiting for the person on the price of the evening', 15], ['Seven courses are written, with the wine beside each', 60]] },
  { project: 'Kettle manual', points: [['Next: the drawings', 70], ['Next: a printer who can do 300 copies by February', 70]] },
  { project: 'Mural', points: [['The fish glow in the dark now; the left third is painted twice', 8], ['Paint for the rest arrives tomorrow', 20]] },
  { project: 'Phone app', points: [['Build 1.4.2 is with the testers, build 1.4.1 crashed on old phones', 22], ['It starts in half the time it took', 22], ['Next: the store page', 22]] },
  { project: 'Desk plants', points: [['The watering plan was wrong for two of the plants and is fixed', 44]] },
  { project: 'Porch', points: [['The offer of the second carpenter is lower by 800 dollars', 75], ['Both offers end on Friday', 75]] },
  { project: 'Newsletter', points: [['Sent to 1,240 people this morning; 31 addresses came back', 160]] },
  { project: 'Cups', points: [['The first eight cups are ordered', 130], ['They arrive on 4 January', 130]] },
  { project: 'Business model', points: [['The low mountain one is written to the end', 28], ['The high mountain one lacks the rent, nobody has found it yet', 28]] },
  { project: 'Ticket office', points: [['pump-7b2d restarts every hour, see logs/pump.log', 14], ['Tickets can be bought, but some people wait a minute', 14]] },
  { project: 'Night bus', points: [['The map is drawn', 300], ['Stuck: the city has not sent the stops', 300]] },
  { project: 'Museum guide', points: [['Recorded in English and French; the Vietnamese voice is not done', 52], ['Next: a walk through the rooms with it on Wednesday', 52]] },
  { project: 'Tiệm bánh', points: [['Trang đặt bánh đã lên từ sáng nay', 20], ['Tiếp theo: ảnh bánh mới', 20]] },
  { project: 'Lịch học', points: [['Kẹt: chưa mở được danh sách lớp trên điện thoại', 35], ['Lịch tuần sau đã xong', 90]] },
  { project: 'Search', points: [['Results come in a third of a second, before it was two', 17], ['Misspelled names are found too', 17]] },
  { project: 'Old photos', points: [['600 of the 2,000 photos are sorted by year', 26], ['It goes on by itself until tonight', 26]] },
]
