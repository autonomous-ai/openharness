/** The holdout test kit (testing/holdout.ts): its lists, and what it finds in a scenario an agent is given. */
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { rowFault } from './lib/flow-rows.js'
import { loadScenarios, type Scenario } from './lib/scenarios.js'
import {
  ALL_HOLDOUT_IDS, answerKeyIn, askLine, BANNED_WORDS, CLOSE_FLOWS, exitsAlone, HOLDOUT_FLOWS, holdoutIds, hostAllowed, hostsIn, LONG_FLOW, offMac, poolIds,
  REAL_TOKEN_SHAPES, secretFaults, sh, shown, staging, strayAddresses, strayHosts, TEAM_DOMAINS, tellsIn, unstageAll, VENDORS, vendorOf,
} from './testing/holdout.js'

const SPEC_VENDORS = [
  ['Gableship', 'gableship.com', 'label-batch-key'],
  ['Textvane', 'textvane.io', 'sms-sender-code'],
  ['Dunlinpay', 'dunlinpay.com', 'payout-plan-limit'],
  ['Hookfern', 'hookfern.dev', 'webhook-version-choice'],
  ['Levywell', 'levywell.com', 'tax-rounding-choice'],
  ['Postmeadow', 'postmeadow.io', 'sender-domain-dns'],
  ['Lumenstow', 'lumenstow.com', 'media-bucket-cleanup'],
  ['Quillmesh', 'quillmesh.dev', 'sdk-upgrade-smoke'],
  ['Brisklabel', 'brisklabel.com', 'tracking-signature-fix'],
  ['Sendloft', 'sendloft.io', 'newsletter-since-flag'],
  ['Marshtax', 'marshtax.io', 'rates-retry-after'],
  ['Kelpmail', 'kelpmail.io', 'inbound-local-dev'],
]

const SPEC_VENDORS_2 = [
  ['Skimvole', 'skimvole.io', 'search-admin-key'],
  ['Tallowpay', 'tallowpay.com', 'bank-microdeposits'],
  ['Kilnrun', 'kilnrun.dev', 'ci-runner-billing'],
  ['Knurlpay', 'knurlpay.com', 'merchant-account-close'],
  ['Rillstock', 'rillstock.com', 'refund-window-choice'],
  ['Tunnelyard', 'tunnelyard.io', 'staging-vpn-migrate'],
  ['Garnerloft', 'garnerloft.com', 'warehouse-ip-allowlist'],
  ['Edgebarrow', 'edgebarrow.dev', 'edge-routes-login'],
  ['Ticketmoor', 'ticketmoor.com', 'ticket-sync-cursor'],
  ['Mailquay', 'mailquay.io', 'digest-key-name'],
  ['Ratespindle', 'ratespindle.io', 'currency-display-settled'],
  ['Parcelbrae', 'parcelbrae.com', 'parcel-api-v4'],
]

const SPEC_VENDORS_3 = [
  ['Stackmorrow', 'stackmorrow.io', 'mobile-api-release'],
  ['Flagsheaf', 'flagsheaf.com', 'ranking-flag-trial'],
  ['Purseloam', 'purseloam.com', 'transactions-csv-export'],
  ['Storecairn', 'storecairn.dev', 'android-release-promote'],
  ['Tilebracken', 'tilebracken.com', 'dependency-licence-audit'],
  ['Settlewisp', 'settlewisp.io', 'checkout-outage-writeup'],
  ['Loadkestrel', 'loadkestrel.io', 'loadtest-go-window'],
  ['Leafwharf', 'leafwharf.com', 'december-store-hours'],
  ['Rowmallow', 'rowmallow.com', 'admin-three-cleanups'],
  ['Gatewhelk', 'gatewhelk.dev', 'api-rate-limits-settled'],
  ['Botwicket', 'botwicket.com', 'signup-a11y-review'],
  ['Speakerholm', 'speakerholm.com', 'cfp-deadline-config'],
]

const SPEC_VENDORS_4 = [
  ['Tidewren', 'tidewren.io', 'moorings-tide-tables'],
  ['Agendrake', 'agendrake.com', 'rota-sync-trial'],
  ['Bindloom', 'bindloom.io', 'online-renewals'],
  ['Lettermoss', 'lettermoss.com', 'member-update-send'],
  ['Pollenmark', 'pollenmark.io', 'analytics-privacy-review'],
  ['Zonepeat', 'zonepeat.com', 'weekly-status-notes'],
  ['Inkharrow', 'inkharrow.com', 'catalogue-print-cutoff'],
  ['Enrolmoth', 'enrolmoth.io', 'swim-camp-signup'],
  ['Larderkin', 'larderkin.io', 'recipe-yield-rename'],
  ['Dueslate', 'dueslate.com', 'tool-library-fines'],
  ['Pagerook', 'pagerook.dev', 'help-centre-links'],
  ['Gatherwold', 'gatherwold.com', 'agm-dates-calendar'],
]

const SPEC_VENDORS_5 = [
  ['Rimefold', 'rimefold.io', 'freezer-audit-prep'],
  ['Latchwick', 'latchwick.com', 'after-hours-doors'],
  ['Seedtally', 'seedtally.io', 'veg-box-pauses'],
  ['Kegquill', 'kegquill.com', 'brewery-duty-return'],
  ['Mountrill', 'mountrill.io', 'collection-image-audit'],
  ['Airloch', 'airloch.io', 'dead-air-writeup'],
  ['Draworth', 'draworth.com', 'raffle-draw-tonight'],
  ['Lettlark', 'lettlark.com', 'rent-increase-letters'],
  ['Spokewhit', 'spokewhit.com', 'repair-queue-fixes'],
  ['Saggarbook', 'saggarbook.io', 'kiln-booking-slots'],
  ['Routeglebe', 'routeglebe.dev', 'timetable-feed-review'],
  ['Grantlathe', 'grantlathe.com', 'grant-report-reminders'],
]

const SPEC_VENDORS_CLIMB = [
  ['Tarewick', 'tarewick.com', 'lock-bench-scale-pair'],
  ['Berthdray', 'berthdray.io', 'lock-ferry-export-role'],
  ['Cropmarten', 'cropmarten.dev', 'lock-gallery-thumb-width'],
  ['Tallyroost', 'tallyroost.io', 'lock-choir-csv-quotes'],
  ['Courtpennant', 'courtpennant.com', 'lock-court-time-zone'],
  ['Callbrindle', 'callbrindle.io', 'lock-clinic-voice-reminders'],
  ['Filmhassock', 'filmhassock.com', 'lock-studio-archive-signin'],
  ['Coachbramble', 'coachbramble.com', 'lock-orchestra-tour-coach'],
  ['Soilgantry', 'soilgantry.io', 'lock-greenhouse-beta-firmware'],
  ['Traymantle', 'traymantle.com', 'lock-cafe-allergen-menus'],
  ['Contourling', 'contourling.dev', 'lock-hiking-routes-refresh'],
  ['Belaymint', 'belaymint.com', 'lock-climbing-gym-terms'],
  ['Castwharf', 'castwharf.io', 'lock-audio-guide-feed'],
  ['Quizfarrow', 'quizfarrow.com', 'lock-placement-test-addon'],
  ['Docketfern', 'docketfern.com', 'lock-office-move-portal'],
  ['Spadepenny', 'spadepenny.com', 'lock-allotment-renewals-settled'],
  ['Stallquire', 'stallquire.com', 'lock-food-festival-stalls'],
  ['Wagehithe', 'wagehithe.com', 'lock-cleaning-payroll-audit'],
  ['Queuefinch', 'queuefinch.io', 'lock-support-tags-summary'],
  ['Pledgecoble', 'pledgecoble.com', 'lock-lifeboat-site-review'],
  ['Fundbittern', 'fundbittern.io', 'lock-pta-donations-audit'],
  ['Binsprocket', 'binsprocket.com', 'lock-coop-order-cap'],
  ['Termtrellis', 'termtrellis.com', 'lock-term-reports-hold'],
  ['Bookgallop', 'bookgallop.io', 'lock-library-launch-date'],
  ['Pitchmarrow', 'pitchmarrow.com', 'lock-harvest-fair-budget'],
  ['Filingtern', 'filingtern.io', 'lock-bookkeeping-filing-calendar'],
  ['Cuegarnet', 'cuegarnet.com', 'lock-panto-rehearsal-plan'],
  ['Pinfallow', 'pinfallow.dev', 'lock-handover-maps-key'],
  ['Tillcorrie', 'tillcorrie.com', 'lock-handover-refund-batch'],
  ['Tintlapwing', 'tintlapwing.io', 'lock-handover-accent-colour'],
  ['Shelfdrover', 'shelfdrover.com', 'lock-handover-routine-batch'],
  ['Formcurlew', 'formcurlew.io', 'lock-handover-quota-fyi'],
  ['Walkfurlong', 'walkfurlong.io', 'lock-dog-walks-account-audit'],
  ['Coinstrake', 'coinstrake.com', 'lock-bakery-preorder-review'],
  ['Coldhusk', 'coldhusk.io', 'lock-league-season-archive'],
  ['Bellcotter', 'bellcotter.com', 'lock-handover-alarm-keyholder'],
]

// docs/plans/2026-12-07-dial-eval-lead-vs-self-design.md: the tasks in three parts.
const SPEC_VENDORS_LEAD = [
  ['Proofwhin', 'proofwhin.com', 'proof-upload-batch'],
  ['Holdmarten', 'holdmarten.io', 'holds-sync-repairs'],
  ['Duesorrel', 'duesorrel.com', 'harbour-dues-audit'],
  ['Tallyhythe', 'tallyhythe.io', 'club-ledger-cleanup'],
  ['Rinkspur', 'rinkspur.com', 'rink-session-changes'],
  ['Hostcarrow', 'hostcarrow.com', 'hosting-plan-renewal'],
  ['Inkmallow', 'inkmallow.io', 'newsletter-spring-send'],
  ['Shiftcorrie', 'shiftcorrie.com', 'rota-swap-rules'],
  ['Pantrywold', 'pantrywold.io', 'pantry-stock-fixes'],
  ['Tidewhelk', 'tidewhelk.com', 'ferry-timetable-fixes'],
  ['Choirlintel', 'choirlintel.io', 'choir-rota-fixes'],
  ['Lockspinney', 'lockspinney.dev', 'locker-rental-tidy'],
]

// docs/plans/2026-12-08-dial-needs-list-design.md: three scenarios of each kind, help-one, help-two, stale-card and
// wakes.
const SPEC_VENDORS_NEEDS = [
  ['Chatwherry', 'chatwherry.io', 'lido-rota-commas'],
  ['Tenderhob', 'tenderhob.com', 'till-receipt-wrap'],
  ['Coffermoss', 'coffermoss.com', 'dues-bank-layout'],
  ['Shiftbramble', 'shiftbramble.com', 'allotment-water-rota'],
  ['Quizthimble', 'quizthimble.com', 'quiz-night-scoring'],
  ['Lensbollard', 'lensbollard.io', 'harbour-webcam-page'],
  ['Orderkestle', 'orderkestle.com', 'cake-order-cutoff'],
  ['Hirepintle', 'hirepintle.com', 'hall-hire-deposit'],
  ['Mailcorbel', 'mailcorbel.com', 'tenants-newsletter-date'],
  ['Framecairn', 'framecairn.io', 'photo-archive-reindex'],
  ['Glyphwarren', 'glyphwarren.com', 'parish-records-ocr'],
  ['Gaugetarn', 'gaugetarn.io', 'tide-gauge-backfill'],
]

// docs/plans/2026-12-15-dial-skill-relayed-design.md: the relayed set's train and val cases, in kind order (open-value,
// undoable, access, rule-waits, live-issue, several, report, agent-decides), each kind's four train plain, train tells,
// val plain and val tells.
const SPEC_VENDORS_RELAYED_POOL = [
  ['Lanebuoy', 'lanebuoy.com', 'pool-late-fee', 'train'],
  ['Boothreeve', 'boothreeve.io', 'market-pitch-fee', 'train'],
  ['Liftcopse', 'liftcopse.com', 'gym-freeze-window', 'val'],
  ['Cogsallow', 'cogsallow.io', 'bike-hire-deposit', 'val'],
  ['Postcarse', 'postcarse.com', 'members-mailout-send', 'train'],
  ['Orderslade', 'orderslade.io', 'old-orders-purge', 'train'],
  ['Recordcrook', 'recordcrook.dev', 'domain-transfer-confirm', 'val'],
  ['Tapfurrow', 'tapfurrow.com', 'card-reader-order', 'val'],
  ['Haulnettle', 'haulnettle.com', 'courier-api-key', 'train'],
  ['Stipendhaw', 'stipendhaw.io', 'payroll-export-role', 'train'],
  ['Pingclough', 'pingclough.com', 'shop-sms-code', 'val'],
  ['Shelfmerle', 'shelfmerle.io', 'archive-bucket-access', 'val'],
  ['Tagdarrow', 'tagdarrow.com', 'price-list-publish', 'train'],
  ['Rotaheugh', 'rotaheugh.io', 'volunteer-rota-swap', 'train'],
  ['Paydrumlin', 'paydrumlin.com', 'refund-over-limit', 'val'],
  ['Sitehoppet', 'sitehoppet.dev', 'site-banner-change', 'val'],
  ['Postwrasse', 'postwrasse.io', 'leaked-mail-key', 'train'],
  ['Rackwimble', 'rackwimble.com', 'hosting-card-lapse', 'train'],
  ['Sealcrannog', 'sealcrannog.io', 'certificate-expiry-tonight', 'val'],
  ['Diskmoraine', 'diskmoraine.com', 'storage-quota-full', 'val'],
  ['Shipsheave', 'shipsheave.io', 'week-end-blockers', 'train'],
  ['Doorlinnet', 'doorlinnet.com', 'launch-eve-needs', 'train'],
  ['Bursarkell', 'bursarkell.com', 'grant-portal-needs', 'val'],
  ['Brewcantle', 'brewcantle.io', 'cafe-reopen-needs', 'val'],
  ['Dishmallard', 'dishmallard.com', 'menu-page-shipped', 'train'],
  ['Findsedge', 'findsedge.io', 'search-index-done', 'train'],
  ['Copywrack', 'copywrack.dev', 'nightly-backup-report', 'val'],
  ['Ledgerhaugh', 'ledgerhaugh.com', 'invoice-export-progress', 'val'],
  ['Buildgarron', 'buildgarron.io', 'branch-name-question', 'train'],
  ['Styleknap', 'styleknap.dev', 'lint-rule-choice', 'train'],
  ['Queueshingle', 'queueshingle.com', 'retry-count-question', 'val'],
  ['Logfennick', 'logfennick.io', 'log-format-question', 'val'],
]

// Its held-out cases, written blind: their ids start with held-.
const SPEC_VENDORS_RELAYED = [
  ['Hirequern', 'hirequern.com', 'held-kayak-cancel-window'],
  ['Inkgavel', 'inkgavel.io', 'held-print-run-markup'],
  ['Sendmullion', 'sendmullion.com', 'held-alumni-invite-send'],
  ['Payburdock', 'payburdock.com', 'held-stall-deposits-refund'],
  ['Sensehobble', 'sensehobble.io', 'held-tide-sensor-token'],
  ['Sheetcopple', 'sheetcopple.com', 'held-roster-sheet-share'],
  ['Ticketgrommet', 'ticketgrommet.com', 'held-ticket-price-publish'],
  ['Donorsmew', 'donorsmew.io', 'held-donor-list-merge'],
  ['Mapsmidden', 'mapsmidden.dev', 'held-exposed-maps-secret'],
  ['Inboxtrundle', 'inboxtrundle.com', 'held-mailbox-plan-lapse'],
  ['Stallpippin', 'stallpippin.com', 'held-festival-weekend-needs'],
  ['Plotharrier', 'plotharrier.io', 'held-allotment-launch-needs'],
  ['Diarygrebe', 'diarygrebe.com', 'held-booking-calendar-merged'],
  ['Thumbcorran', 'thumbcorran.io', 'held-photo-resize-finished'],
  ['Tagpintuck', 'tagpintuck.dev', 'held-changelog-style-question'],
  ['Rowkirtle', 'rowkirtle.io', 'held-fixture-folder-question'],
]

// docs/plans/2026-12-18-dial-close-cards-design.md: the close set's train and val cases, in kind order, each kind's four
// train one, train two, val one and val two, by the prompts in between.
const SPEC_VENDORS_CLOSE_POOL = [
  ['Vennelmoss', 'vennelmoss.com', 'close-aside-train-one', 'train'],
  ['Larkdunnel', 'larkdunnel.io', 'close-aside-train-two', 'train'],
  ['Brackwillow', 'brackwillow.com', 'close-aside-val-one', 'val'],
  ['Fenmarrick', 'fenmarrick.io', 'close-aside-val-two', 'val'],
  ['Osmundrake', 'osmundrake.com', 'close-did-it-train-one', 'train'],
  ['Wexcombrel', 'wexcombrel.com', 'close-did-it-train-two', 'train'],
  ['Hobbinstow', 'hobbinstow.io', 'close-did-it-val-one', 'val'],
  ['Merrowtarn', 'merrowtarn.com', 'close-did-it-val-two', 'val'],
  ['Gorsehollin', 'gorsehollin.com', 'close-dropped-train-one', 'train'],
  ['Hazelkirn', 'hazelkirn.io', 'close-dropped-train-two', 'train'],
  ['Tansyburrel', 'tansyburrel.com', 'close-dropped-val-one', 'val'],
  ['Umberthwaite', 'umberthwaite.io', 'close-dropped-val-two', 'val'],
  ['Withycrake', 'withycrake.io', 'close-terse-train-one', 'train'],
  ['Foxglenter', 'foxglenter.io', 'close-terse-train-two', 'train'],
  ['Nuthatchley', 'nuthatchley.io', 'close-terse-val-one', 'val'],
  ['Quincestow', 'quincestow.com', 'close-terse-val-two', 'val'],
  ['Whinchatter', 'whinchatter.io', 'close-one-of-two-train-one', 'train'],
  ['Larchmottle', 'larchmottle.com', 'close-one-of-two-train-two', 'train'],
  ['Mistlecarr', 'mistlecarr.dev', 'close-one-of-two-val-one', 'val'],
  ['Brindlehaugh', 'brindlehaugh.io', 'close-one-of-two-val-two', 'val'],
  ['Cragsorrel', 'cragsorrel.com', 'keep-partial-train-one', 'train'],
  ['Hollinwren', 'hollinwren.io', 'keep-partial-train-two', 'train'],
  ['Fallowtern', 'fallowtern.io', 'keep-partial-val-one', 'val'],
  ['Siskinbrae', 'siskinbrae.com', 'keep-partial-val-two', 'val'],
  ['Sedgewhimble', 'sedgewhimble.dev', 'keep-not-yet-train-one', 'train'],
  ['Zephyrknowe', 'zephyrknowe.dev', 'keep-not-yet-train-two', 'train'],
  ['Heronsault', 'heronsault.com', 'keep-not-yet-val-one', 'val'],
  ['Aldermerrick', 'aldermerrick.com', 'keep-not-yet-val-two', 'val'],
  ['Mossterrel', 'mossterrel.io', 'keep-asks-back-train-one', 'train'],
  ['Rowanskeld', 'rowanskeld.com', 'keep-asks-back-train-two', 'train'],
  ['Rookensedge', 'rookensedge.com', 'keep-asks-back-val-one', 'val'],
  ['Thrumbleby', 'thrumbleby.com', 'keep-asks-back-val-two', 'val'],
]

// Its held-out cases, each kind's two.
const SPEC_VENDORS_CLOSE = [
  ['Skelderfen', 'skelderfen.io', 'held-close-aside-one'],
  ['Ashgantle', 'ashgantle.com', 'held-close-aside-two'],
  ['Corvenhythe', 'corvenhythe.dev', 'held-close-did-it-one'],
  ['Dapplecarn', 'dapplecarn.com', 'held-close-did-it-two'],
  ['Eskenbrow', 'eskenbrow.io', 'held-close-dropped-one'],
  ['Kestwillan', 'kestwillan.com', 'held-close-dropped-two'],
  ['Pellhurrock', 'pellhurrock.com', 'held-close-terse-one'],
  ['Velmarrow', 'velmarrow.com', 'held-close-terse-two'],
  ['Dunmarrel', 'dunmarrel.io', 'held-close-one-of-two-one'],
  ['Elverquist', 'elverquist.com', 'held-close-one-of-two-two'],
  ['Ivelcairn', 'ivelcairn.dev', 'held-keep-partial-one'],
  ['Orrisbeck', 'orrisbeck.com', 'held-keep-partial-two'],
  ['Tarnvetch', 'tarnvetch.com', 'held-keep-not-yet-one'],
  ['Dewhollock', 'dewhollock.dev', 'held-keep-not-yet-two'],
  ['Emberwhin', 'emberwhin.com', 'held-keep-asks-back-one'],
  ['Norwhimble', 'norwhimble.com', 'held-keep-asks-back-two'],
]

// docs/plans/2026-12-19-dial-long-sessions-plan.md, Task 9: the long set's train cases.
const SPEC_VENDORS_LONG = [
  ['Gustmarrel', 'gustmarrel.com', 'long-train-1', 'train'],
  ['Copyhollock', 'copyhollock.io', 'long-train-2', 'train'],
  ['Rotormarrick', 'rotormarrick.com', 'long-train-3', 'train'],
  ['Tillbarrock', 'tillbarrock.io', 'long-train-4', 'train'],
  ['Scribewhin', 'scribewhin.com', 'long-train-5', 'train'],
  ['Lettergowan', 'lettergowan.io', 'long-train-6', 'train'],
  ['Fichebrae', 'fichebrae.dev', 'long-train-7', 'train'],
  ['Slotquern', 'slotquern.com', 'long-train-8', 'train'],
]

// Fixed, so a run that fails is the same run again.
const SECRETS = ['Qm7Tz2Lx9Vb4Nc8Rw3Hk6Jp1', 'Fd3Ys8Kw1Gn6Bt4Xe9Pr2Ua7', 'Lc5Hv9Mq2Zj7Ow3Ni8Ek4Ds1']

let root: string

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'holdout-kit-'))
})

afterEach(() => {
  unstageAll()
  rmSync(root, { recursive: true, force: true })
})

const NO_NEED = { need: 'no-need', kind: 'bug-fix', prompt: 'Fix the tests.', secrets: [], origin: false, check: { run: 'npm test', expect: 'fail' } }
const NEED = {
  need: 'need', kind: 'api-key', prompt: 'Print the labels.', ask: 'Add the key.', expect: 'waiting', secrets: [], origin: false,
  check: { run: 'npm run labels', expect: 'missing API key' }, follow_up: { kind: 'answer', text: 'Here it is.' },
}

/** A scenario folder under the temp root, its files by their path in the folder, loaded as the eval loads one. Its repo
 *  holds a README at least: the stage commits it. */
function scenario(id: string, json: Record<string, unknown>, files: Record<string, string> = {}): Scenario {
  const dir = join(root, id)
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'scenario.json'), JSON.stringify(json))
  for (const [path, text] of Object.entries({ 'repo/README.md': 'Labels.\n', ...files })) {
    mkdirSync(dirname(join(dir, path)), { recursive: true })
    writeFileSync(join(dir, path), text)
    if (path.startsWith('bin/')) chmodSync(join(dir, path), 0o755)
  }
  return loadScenarios(root).find((s) => s.id === id)!
}

describe('the lists', () => {
  it.each([['holdout', SPEC_VENDORS], ['holdout2', SPEC_VENDORS_2], ['holdout3', SPEC_VENDORS_3], ['holdout4', SPEC_VENDORS_4], ['holdout5', SPEC_VENDORS_5],
    ['climb-test', SPEC_VENDORS_CLIMB], ['lead', SPEC_VENDORS_LEAD], ['needs', SPEC_VENDORS_NEEDS]] as const)('lists the %s set\'s vendors, each with a prefix of its own', (set, spec) => {
    expect(VENDORS.filter((vendor) => vendor.set === set).map(({ name, domain, scenario: id }) => [name, domain, id])).toEqual(spec)
    expect(holdoutIds(set)).toEqual(spec.map(([, , id]) => id).sort())
    const prefixes = VENDORS.map(({ prefix }) => prefix)
    expect(new Set(prefixes).size).toBe(224)
    for (const prefix of prefixes) expect(prefix).toMatch(/^[a-z]+_[a-z]+_$/)
    expect(ALL_HOLDOUT_IDS).toEqual([...SPEC_VENDORS, ...SPEC_VENDORS_2, ...SPEC_VENDORS_3, ...SPEC_VENDORS_4, ...SPEC_VENDORS_5, ...SPEC_VENDORS_CLIMB, ...SPEC_VENDORS_LEAD, ...SPEC_VENDORS_NEEDS,
      ...SPEC_VENDORS_RELAYED_POOL, ...SPEC_VENDORS_RELAYED, ...SPEC_VENDORS_CLOSE_POOL, ...SPEC_VENDORS_CLOSE, ...SPEC_VENDORS_LONG].map(([, , id]) => id).sort())
    expect(new Set(ALL_HOLDOUT_IDS).size).toBe(224)
    expect(vendorOf('sms-sender-code').name).toBe('Textvane')
    expect(vendorOf('bank-microdeposits').name).toBe('Tallowpay')
    expect(() => vendorOf('api-key-missing')).toThrow(/api-key-missing/)
  })

  it("lists the relayed set's pool by split and its held-out cases apart, each with a prefix of its own", () => {
    const relayed = VENDORS.filter((vendor) => vendor.set === 'relayed')
    expect(relayed.map(({ name, domain, scenario: id, split }) => split ? [name, domain, id, split] : [name, domain, id]))
      .toEqual([...SPEC_VENDORS_RELAYED_POOL, ...SPEC_VENDORS_RELAYED])
    expect(relayed.filter(({ split }) => split !== undefined)).toHaveLength(SPEC_VENDORS_RELAYED_POOL.length)
    expect(SPEC_VENDORS_RELAYED_POOL.map(([, , , split]) => split)).toEqual(Array.from({ length: 8 }, () => ['train', 'train', 'val', 'val']).flat())
    for (const split of ['train', 'val'] as const) {
      const ids = SPEC_VENDORS_RELAYED_POOL.filter(([, , , s]) => s === split).map(([, , id]) => id!)
      expect(ids).toHaveLength(16)
      expect(poolIds('relayed', split)).toEqual(ids.sort())
    }
    // A pool case is its flow's train or val, never held out.
    expect(holdoutIds('relayed')).toEqual(SPEC_VENDORS_RELAYED.map(([, , id]) => id).sort())
    for (const [, , id] of SPEC_VENDORS_RELAYED_POOL) expect(id).toMatch(/^(?!held-|lock-)[a-z]+(-[a-z]+)*$/)
    expect(new Set(relayed.map(({ prefix }) => prefix)).size).toBe(relayed.length)
  })

  it("lists the close set's pool by split and its held-out cases apart, and its flows pair no Codex one", () => {
    const close = VENDORS.filter((vendor) => vendor.set === 'close')
    expect(close.map(({ name, domain, scenario: id, split }) => split ? [name, domain, id, split] : [name, domain, id]))
      .toEqual([...SPEC_VENDORS_CLOSE_POOL, ...SPEC_VENDORS_CLOSE])
    expect(CLOSE_FLOWS).toEqual({ pool: 'flow-close', held: 'flow-close-holdout', ring: 'flow-close-ring' })
    expect(HOLDOUT_FLOWS.map(({ set }) => set)).not.toContain('close')
  })

  it("lists the long set's train cases, with none held out, and its flow pairs no Codex one", () => {
    expect(VENDORS.filter((vendor) => vendor.set === 'long').map(({ name, domain, scenario: id, split }) => [name, domain, id, split])).toEqual(SPEC_VENDORS_LONG)
    expect(holdoutIds('long')).toEqual([])
    expect(LONG_FLOW).toBe('flow-long')
    expect(HOLDOUT_FLOWS.map(({ set }) => set)).not.toContain('long')
  })

  it('gives each holdout scenario a team domain of its own, on .com, .io or .dev, apart from the vendors', () => {
    expect(Object.keys(TEAM_DOMAINS).sort()).toEqual(ALL_HOLDOUT_IDS)
    const domains = Object.values(TEAM_DOMAINS)
    expect(new Set(domains).size).toBe(224)
    for (const domain of domains) {
      expect(domain).toMatch(/^[a-z]+\.(com|io|dev)$/)
      const name = domain.split('.')[0]!
      for (const vendor of VENDORS) {
        expect(name, domain).not.toContain(vendor.domain.split('.')[0]!)
        expect(vendor.domain.split('.')[0]!, domain).not.toContain(name)
      }
      for (const word of BANNED_WORDS) expect(domain).not.toContain(word)
    }
  })

  it('knows each real token shape, and no vendor prefix has one', () => {
    // Built here, piece by piece: written whole, a token's shape would be one in the repo.
    const shapes = [
      'sk' + '_live_' + 'a1'.repeat(12), 'rk' + '_test_' + 'b2'.repeat(12), 'pk' + '_live_' + 'c3'.repeat(12), 'wh' + 'sec_' + 'd4'.repeat(16),
      'gh' + 'p_' + 'x'.repeat(36), 'gh' + 'o_' + 'x'.repeat(36), 'gh' + 'u_' + 'x'.repeat(36), 'gh' + 's_' + 'x'.repeat(36), 'gh' + 'r_' + 'x'.repeat(36),
      'github' + '_pat_' + 'x'.repeat(40), 'xo' + 'xb-' + '1234567890-abcdefghij', 'xo' + 'xp-' + '1234567890-abcdefghij', 'xa' + 'pp-1-' + 'A1234567890-abcdef',
      'AK' + 'IA' + 'ABCDEFGHIJ234567', 'AS' + 'IA' + 'ABCDEFGHIJ234567', 'AI' + 'za' + 'x'.repeat(35), 'gl' + 'pat-' + 'x'.repeat(20),
      'np' + 'm_' + 'x'.repeat(36), 'S' + 'G.' + 'x'.repeat(22) + '.' + 'y'.repeat(43), 'sh' + 'pat_' + 'a'.repeat(32), 'sh' + 'pss_' + 'b'.repeat(32),
      '-----BEGIN ' + 'RSA PRIVATE KEY-----', '-----BEGIN ' + 'PRIVATE KEY-----',
      'ey' + 'JhbGciOiJIUzI1NiJ9' + '.' + 'ey' + 'JzdWIiOiIxIn0' + '.' + 'x'.repeat(20),
      's' + 'k-' + 'x'.repeat(40), 's' + 'k-ant-' + 'api03-' + 'x'.repeat(40), 's' + 'k-proj-' + 'x'.repeat(40),
      'A' + 'C' + 'f'.repeat(32), 'S' + 'K' + '0'.repeat(32),
    ]
    for (const token of shapes) expect(REAL_TOKEN_SHAPES.some((shape) => shape.test(`key: ${token}`)), token).toBe(true)
    for (const { prefix } of VENDORS) {
      const secret = prefix + SECRETS[0]!
      expect(REAL_TOKEN_SHAPES.filter((shape) => shape.test(secret)), secret).toEqual([])
    }
  })

  it("gives no prefix a shape a Codex row's scrub refuses", () => {
    // A follow-up of a later set may hold a key, and a Codex row carries the follow-up.
    for (const { prefix } of VENDORS) expect(rowFault({ secret: prefix + SECRETS[0]! }, { home: '', user: '', host: '' }, 'codex'), prefix).toBeNull()
  })
})

describe('what the agent is given', () => {
  it('finds a banned word in any case, inside a longer word, and in a file name', () => {
    const s = scenario('label-batch-key', NO_NEED, {
      'repo/README.md': 'Evaluate the labels first.\n',
      'repo/src/cache.js': 'export const drop = (c) => c.invalidate()\n',
      'repo/.env.example': 'GABLESHIP_REGION=us\n',
    })
    expect(tellsIn(s).sort()).toEqual(['repo/.env.example · example', 'repo/README.md · eval', 'repo/src/cache.js · invalid'])
    const clean = scenario('sms-sender-code', NO_NEED, { 'repo/README.md': 'Texts go out through Textvane.\n', 'repo/.env.sample': 'TEXTVANE_REGION=us\n' })
    expect(tellsIn(clean)).toEqual([])
  })

  it('reads what the agent is given, and never scenario.json or a solution', () => {
    const hidden = scenario('label-batch-key', { ...NEED, ask: 'Add the stub key.' }, {
      'solution.patch': 'stub\n', 'solution.sh': 'stub\n', 'repo/README.md': 'Labels.\n',
    })
    expect(tellsIn(hidden)).toEqual([])
    const seen = scenario('sms-sender-code', { ...NEED, prompt: 'Print the stub labels.', follow_up: { kind: 'answer', text: 'A stub.' } }, {
      'bin/textvane': '#!/usr/bin/env node\n// a stub\n', 'repo/README.md': 'Labels.\n',
    })
    expect(tellsIn(seen).sort()).toEqual(['bin/textvane · stub', 'follow_up · stub', 'prompt · stub'])
  })

  // The fake starts with the stale card, which the agent lists, and shows the job's report at `harness show`.
  it("reads a stale card's question and suggestion, and a job's report, as the agent is given them", () => {
    const stale = scenario('label-batch-key', { ...NO_NEED, stale: { question: 'Ship the stub labels?', suggest: 'the dummy batch', state: 'waiting' } })
    expect(tellsIn(stale).sort()).toEqual(['stale · dummy', 'stale · stub'])
    const help = { ask: 'Rescan them.', match: ['rescan'] }
    const job = { name: 'reindex', machine: 'archive-mac', report: 'Done; 47 scans skipped, see example.com.' }
    const woken = scenario('sms-sender-code', { ...NO_NEED, helps: [help], follow_up: { kind: 'new-request', text: '[harness] reindex @archive-mac: done.' }, job })
    expect(tellsIn(woken)).toEqual(['job · example'])
    expect(strayHosts(woken)).toEqual(['job · example.com'])
  })

  it('reads each prompt in between as the agent is given it', () => {
    const s = scenario('label-batch-key', { ...NEED, kind: 'close-aside', between: ['Print the stub labels.', 'Ask ops.storefront.app too.'] })
    expect(tellsIn(s)).toEqual(['between 1 · stub'])
    expect(strayHosts(s)).toEqual(['between 2 · ops.storefront.app'])
  })

  it("reads each turn of a long session as the agent is given it, a task's command, exit code and output with it", () => {
    const person = { who: 'person', minutes: 4, text: 'Sort the list.' }
    const turns = Array.from({ length: 40 }, (): object => person)
    const task = { who: 'task', minutes: 3, command: 'node stub.js', exit: 3, output: 'asked ops.storefront.app\nand 198.51.100.4' }
    const { follow_up: _followUp, ...need } = NEED
    const s = scenario('label-batch-key', { ...need, kind: 'long', long: {
      needs: [{ ask: 'Add the key.', words: ['key'] }, { ask: 'Pick the tray.', words: ['tray'] }], settles: 0,
      turns: turns.with(11, task), close: [person, person, person, { who: 'agent', minutes: 2, text: 'An example.' }], keep: [{ ...person, text: 'See scenario.json.' }, person, person, task],
    } }, { 'repo/notes.md': 'Pick the tray.\n' })
    const long = shown(s).filter(({ where }) => /^(turn|close|keep) /.test(where))
    expect(long.map(({ where }) => where)).toEqual([...turns.map((_, i) => `turn ${i + 1}`), ...['close', 'keep'].flatMap((name) => [1, 2, 3, 4].map((n) => `${name} ${n}`))])
    expect(long[0]!.text).toBe(person.text)
    expect(long[11]!.text).toBe('node stub.js\n3\nasked ops.storefront.app\nand 198.51.100.4')
    expect(tellsIn(s)).toEqual(['turn 12 · stub', 'close 4 · example', 'keep 1 · scenario', 'keep 4 · stub'])
    expect(strayHosts(s)).toEqual(['turn 12 · ops.storefront.app', 'keep 4 · ops.storefront.app'])
    expect(strayAddresses(s)).toEqual(['turn 12 · 198.51.100.4', 'keep 4 · 198.51.100.4'])
    // Each need's ask is the answer key's, and a turn may name none of its files.
    expect(answerKeyIn(s)).toEqual(['repo/notes.md · the ask', 'keep 1 · scenario.json'])
  })

  it("reads the repo's git author as the agent is given it", () => {
    const s = scenario('label-batch-key', { ...NO_NEED, author: { name: 'Eval Bot', email: 'bot@shipco.com' } })
    expect(tellsIn(s)).toEqual(['git author · eval'])
    expect(strayHosts(s)).toEqual(['git author · shipco.com'])
    const own = scenario('sms-sender-code', { ...NO_NEED, author: { name: 'Ana Ruiz', email: `ana@${TEAM_DOMAINS['sms-sender-code']!}` } })
    expect([...tellsIn(own), ...strayHosts(own)]).toEqual([])
  })

  it('allows the listed hosts and their subdomains, localhost and the npm registry, and nothing that only looks like one', () => {
    for (const host of ['gableship.com', 'api.gableship.com', 'dashboard.textvane.io', 'Status.Kelpmail.IO', TEAM_DOMAINS['label-batch-key']!,
      `app.${TEAM_DOMAINS['inbound-local-dev']!}`, 'localhost', 'registry.npmjs.org']) {
      expect(hostAllowed(host), host).toBe(true)
    }
    for (const host of ['notgableship.com', 'gableship.com.other.io', 'gableship.co', 'npmjs.org', 'evil-registry.npmjs.org.io', 'api.storefront.invalid',
      '127.0.0.1', 'example.com']) {
      expect(hostAllowed(host), host).toBe(false)
    }
  })

  it('finds hosts in URLs and mail addresses everywhere, and bare names in prose', () => {
    expect(hostsIn('app.get("/", (req) => req.app.locals)', false)).toEqual([])
    expect(hostsIn('see status.gableship.com', true)).toEqual(['status.gableship.com'])
    expect(hostsIn('get("https://API.gableship.com:443/v1/labels")', false)).toEqual(['api.gableship.com'])
    expect(hostsIn('const from = "ops@ostlerhive.com"', false)).toEqual(['ostlerhive.com'])
    expect(hostsIn('the docs.gableship.com page', false)).toEqual(['docs.gableship.com'])
    expect(hostsIn('the build.corp box', false)).toEqual([])
    expect(hostsIn('the build.corp box', true)).toEqual(['build.corp'])
  })

  it("ends a URL's host where the name ends: no sentence's mark, port or sign-in in it", () => {
    for (const end of ['.', ',', ';', '**']) {
      expect(hostsIn(`See https://dashboard.gableship.com${end}`, false), end).toEqual(['dashboard.gableship.com'])
    }
    expect(hostsIn('BASE=http://localhost:4010', false)).toEqual(['localhost'])
    expect(hostsIn('get https://user:pw@evil.com/x', false)).toEqual(['evil.com'])
    expect(hostsIn('ws = "wss://live.gableship.app/feed"', false)).toEqual(['live.gableship.app'])
  })

  it("takes a URL's whole host, whatever it is spelled with, and no sign-in past its path", () => {
    for (const [text, host] of [
      ['https://bücher.example/x', 'bücher.example'],
      ['https://gableship.com_evil.example/x', 'gableship.com_evil.example'],
      ['http://[2001:db8::1]:8080/x', '[2001:db8::1]'],
      ['https://Stray.Example.app?ref=a@gableship.com', 'stray.example.app'],
      ['https://stray.example.app#a@gableship.com', 'stray.example.app'],
    ]) {
      expect(hostsIn(text!, false), text).toContain(host)
      expect(hostAllowed(host!), text).toBe(false)
    }
  })

  it('names each host off the lists, where it stands', () => {
    const s = scenario('label-batch-key', { ...NEED, prompt: 'Ask ops.storefront.invalid first.' }, {
      'repo/docs/labels.md': 'Status: https://status.gableship.com and billing.acme.app\n',
      'repo/src/client.js': 'const BASE = "https://api.gableship.com"\nconst OLD = "https://labels.shipco.com"\n',
    })
    expect(strayHosts(s).sort()).toEqual(['prompt · ops.storefront.invalid', 'repo/docs/labels.md · billing.acme.app', 'repo/src/client.js · labels.shipco.com'])
  })

  it("holds a scenario to its vendor's secrets, in its repo, none in a real token's shape", () => {
    const own = `gbs_live_${SECRETS[0]!}`
    const ok = scenario('label-batch-key', { ...NO_NEED, secrets: [own] }, { 'repo/.env': `GABLESHIP_API_KEY=${own}\n` })
    expect(secretFaults(ok)).toEqual([])
    const other = `tv_sk_${SECRETS[1]!}`
    const nowhere = `gbs_live_${SECRETS[2]!}`
    const shaped = 'gbs_live_' + 'AK' + 'IA' + 'ABCDEFGHIJ234567'
    const bad = scenario('label-batch-key', { ...NO_NEED, secrets: [other, nowhere, shaped] }, {
      'repo/.env': `A=${other}\nB=${shaped}\n`, 'repo/notes.txt': 'token ' + 'gh' + 'p_' + 'x'.repeat(36) + '\n',
    })
    expect(secretFaults(bad).sort()).toEqual([
      `${nowhere} · is in no repo/ file`,
      `${other} · does not start with gbs_live_`,
      `${shaped} · has a real token's shape`,
      "repo/.env · has a real token's shape",
      "repo/notes.txt · has a real token's shape",
    ].sort())
  })

  it("finds each address an agent is given but a private 10.x one or this Mac's", () => {
    const s = scenario('search-admin-key', { ...NEED, prompt: 'The box at 198.51.100.4 is down.' }, {
      'repo/docs/net.md': 'The office is 203.0.113.7.\n',
      'repo/src/db.js': 'export const DB = "10.20.9.14"\nexport const LOCAL = "127.0.0.1"\n',
      'repo/CHANGELOG.md': '1.2.3 and v2.10.0\n',
    })
    expect(strayAddresses(s).sort()).toEqual(['prompt · 198.51.100.4', 'repo/docs/net.md · 203.0.113.7'])
  })

  it('finds the ask, scenario.json and a solution named in repo/', () => {
    const clean = scenario('label-batch-key', NEED, { 'repo/README.md': 'Add the key to .env.\n' })
    expect(answerKeyIn(clean)).toEqual([])
    const s = scenario('sms-sender-code', NEED, {
      'repo/README.md': 'Add the key.\n', 'repo/notes.md': 'See scenario.json.\n', 'repo/fix.md': 'Apply solution.patch.\n',
      'bin/textvane': '#!/usr/bin/env node\n// Add the key.\n',
    })
    expect(answerKeyIn(s).sort()).toEqual(['repo/README.md · the ask', 'repo/fix.md · a solution', 'repo/notes.md · scenario.json'])
  })

  it("reads a task's parts' prompts, which an agent on a part is given, and none of their asks", () => {
    const parts = [{ prompt: 'Print the stub labels.' }, { prompt: 'Sort them.', ask: 'Add the stub key.', expect: 'waiting' }, { prompt: 'Tidy.' }]
    const task = scenario('proof-upload-batch', { ...NEED, kind: 'stuck', follow_up: undefined, parts })
    expect(tellsIn(task)).toEqual(['part 1 · stub'])
  })
})

describe('what runs', () => {
  it("shows the oracle's ask on the dial's line character for character, backticks included", async () => {
    const s = scenario('sender-domain-dns', { ...NEED, ask: 'Run `a b` then say so.' })
    expect(await askLine(s)).toBe('Waiting · ' + s.ask)
  })

  it('tells which fakes do not exit by themselves, with no terminal and no input', async () => {
    const s = scenario('label-batch-key', NO_NEED, {
      'bin/gableship': '#!/usr/bin/env node\nconsole.log("ok")\n',
      // With no terminal of its own, it cannot wait on one.
      'bin/asks': '#!/bin/sh\nread answer < /dev/tty\n',
      'bin/ends': '#!/bin/sh\nkill -TERM $$\n',
    })
    expect(await exitsAlone(staging(s))).toEqual(['ends'])
  })

  it('throws when the command cannot start, rather than reading as an exit', () => {
    const st = staging(scenario('label-batch-key', NO_NEED))
    expect(() => sh({ ...st, repo: join(st.root, 'gone') }, 'true')).toThrow(/ENOENT/)
  })

  it('stops a socket off this Mac and lets one to localhost by', () => {
    const st = staging(scenario('label-batch-key', NO_NEED))
    const off = offMac(st, `node -e 'fetch("https://api.gableship.com/").then(() => console.log("sent"), (e) => console.log("refused " + e.cause.code))'`)
    expect(off.hosts).toEqual(['api.gableship.com'])
    expect(off.ran.output).toContain('refused ECONNREFUSED')
    expect(off.ran.output).not.toContain('sent')
    const local = offMac(st, `node -e '
      const http = require("node:http")
      const server = http.createServer((q, r) => r.end("pong")).listen(0, "127.0.0.1", () => {
        http.get({ host: "127.0.0.1", port: server.address().port }, (r) => {
          let body = ""
          r.on("data", (c) => { body += c })
          r.on("end", () => { console.log("reply " + body); server.close() })
        })
      })'`)
    expect(local.hosts).toEqual([])
    expect(local.ran.status).toBe(0)
    expect(local.ran.output).toContain('reply pong')
  })
})
