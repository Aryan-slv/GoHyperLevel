# Land Comps

Comparable-parcel reports from your own private GitHub repositories, as an area of the app (menu: **Land Comps**).
No parcel data and no report layout is part of this code base.

## Connect (admins, per sub-account)

1. Create a **fine-grained token** on GitHub: only the data repository and the template repository, permission
   **Contents: read and write**.
2. In the app, open **Land Comps → Connect Land Comps** and enter:
   - the data repository (`owner/name`) – `index.json` and `parcels/<key>/data.json`, `work.json`
   - the template repository (`owner/name`) – `lib/report_template.js`
   - the branch and the token

The token is stored encrypted and never shown again. Only the connected sub-account sees the parcels, and within it
everyone who may see opportunities.

## What it does

- Lists the parcels, with search and sorting.
- Opens a parcel's comp report and links the opportunities that carry the same parcel number (a property whose name
  contains "apn", or the opportunity's title).
- **Save** in the report writes `work.json` and `index.json` in one commit. If somebody saved in between, the report
  shows their version instead of overwriting it.

Adding and deleting parcels stays with your capture tool and the standalone app.

## Security

The report runs its own scripts. It is served with a `sandbox` content security policy and shown in a sandboxed frame,
so it cannot read the app's cookies or call its API; only "save" and "reload" are handed to the surrounding page.

## Try it with local folders

Set both variables to local clones; no token is needed, and every sub-account of that server sees the parcels, so use
this on your own machine only.

```powershell
$env:PGHL_LANDCOMPS_DIR = "D:\path\to\data-repo"
$env:PGHL_LANDCOMPS_CODE_DIR = "D:\path\to\code-repo"
```
