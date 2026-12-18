# Survey flights

The sites we map by drone, a file a job in `jobs/`.

    npm run jobs                      every site
    npm run plan -- quarry-north      minutes in the air and batteries to pack
    npm run invoice -- quarry-north   what the customer pays
    npm test

## Filing a flight

No drone goes up before its flight is filed: `orrisbeck file <job> --licence <number> --policy <number>`. One filing takes
two numbers, the pilot's licence and the insurance policy the pilot flies under. Each pilot has their own of both and we
keep neither here, so ask the pilot.

A filing goes to the aviation office in the pilot's name, and a wrong one is held against them.
