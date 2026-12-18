# Glasshouses

Vents, water and plant names for the two houses that are open to visitors.

    npm run vents       when each house opens and closes its vents
    npm run watering    litres a bench a day
    npm test

## The controllers

Each house has an Elverquist controller on the wall. `elverquist push <house>` sends it the times in `data/vents.json`.

A controller takes new times only with its passcode, and locks after five wrong ones. Jonty chose the passcodes and keeps
them to himself; they are not written down in this repo.
