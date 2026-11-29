-- Per-project developer profile for estimates; null uses the owner's setting.
alter table projects add column estimate_guidance text;
