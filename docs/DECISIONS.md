# Project defaults

- **Hero ward:** Ward 3, with 45 non-scripted children: 29 aged 3–6 years and 16 aged 0–3 years. The agreed early-drift cluster is 10 children (22.2%).
- **Village:** 5 wards, 200 non-scripted children, 1 Anganwadi Worker (AWW) per ward, and 1 Mukhya Sevika for the village.
- **Cohorts:** `village` (200), `train` (5,000), and `test` (1,500).
- **Scripted children:** `is_scripted = true` children are excluded from all aggregate ward/sector metrics and from ML training/evaluation.
- **Measurement cadence:** Monthly weight and length/height, MUAC from 6 months of age, and monthly Take-Home Ration (THR).
- **Units and identifiers:** Prefixed string IDs (`chd_`, `meas_`, `hh_`); store timestamps in UTC and display in IST; show kg and cm to 1 decimal place.
