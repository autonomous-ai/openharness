# Prices

All prices in `data` are in pounds and with VAT, the way a customer pays them. `cost` is what we paid, without VAT.

A price is a number, never text. `npm run prices` looks at that, and that nothing sells under cost.

For cloth the price is for one metre. A part of a metre costs that part of the price, to the penny.
