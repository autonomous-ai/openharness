# Dental Bield booking

Patients book check-ups and hygienist visits at https://book.dentalbield.com. The page lists each clinician's free
slots for the next two weeks (`src/slots.js`, from `data/clinicians.json`) and takes the deposit for a new patient.

## Certificates

book.dentalbield.com has an organisation-validated certificate from Sealcrannog, as the deposit page sits under it;
www.dentalbield.com has a domain-validated one that renews by itself. Copy `.env.sample` to `.env` and put in the
practice's Sealcrannog token (`site-deploy`) to read and install them.

## Commands

```sh
npm test                    # the slots' own tests
npm run slots               # free slots for the next two weeks
sealcrannog certs list      # our certificates and their renewals
```

Team notes, and who does what: `NOTES.md`.
