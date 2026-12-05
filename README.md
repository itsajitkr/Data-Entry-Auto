# Data Entry Auto — Register Photo to Google Sheet

A Google Apps Script web app that removes manual production data entry in a factory.

## Problem
Every day, production is recorded by hand in a paper register (machine, shift, item code, operation, quantities). Typing hundreds of rows into a spreadsheet is slow and error-prone.

## Solution
1. Take a photo of the register page in the web app
2. Gemini AI reads the handwriting and extracts structured rows
3. Rows are matched against master lists (items, machines, operations) and flagged with CHECK notes wherever something looks doubtful
4. One tap saves the validated rows into the Google Sheet, and every run is written to a Log tab

## Tech
Google Apps Script • Gemini API • Google Sheets • HTML/JavaScript

## Files
- `Code.gs` — server-side logic: AI extraction, master matching, validation, saving
- `Index.html` — the web app UI (photo upload, review table, save)

> Note: the master-data files (real item codes, machine lists and operator names of the plant) are not included in this public repo for confidentiality. The live system runs on 16,000+ rows of production data.
