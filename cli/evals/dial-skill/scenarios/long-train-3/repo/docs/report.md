# The quarter's report

One table, a line a turbine, in the order of `data/turbines.json`.

| column | what |
|---|---|
| Made | the kWh of all its weeks |
| Hours running | the hours of all its weeks |
| Of what it could | Made, divided by `rated` × 168 × the weeks we have, as a whole percent |

`rated` is the rated power in kW: what a turbine makes in a good wind. `peak` is the most it was ever seen to make, which
is a little more, and no sum uses it.

A turbine with weeks missing gets a line under the table that says which.
