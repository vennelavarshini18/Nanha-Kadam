# Deploy Nanha Kadam on Render’s free tier

The Blueprint provisions a static site for the React PWA, a free FastAPI web service, and a free Postgres database. The API and database run in Singapore. Render generates a persistent signing key, gives the API the database’s internal URL, and gives the frontend the API’s public URL at build time. The API applies migrations when it starts and loads the bundled synthetic data into a fresh database. Later starts keep the existing demo records.

## Connect the repository

1. Commit and push the deployment files to the GitHub branch you want to deploy. Use a GitHub account that can grant Render access to the repository.
2. In the [Render dashboard](https://dashboard.render.com/), choose **New → Blueprint**, connect the repository, and select the branch you pushed. Keep the default Blueprint path, `render.yaml`.
3. Review the resources before selecting **Deploy Blueprint**. The API and Postgres should both show **Free**. The frontend should show **Static Site**. Render allows one active free Postgres instance per workspace.
4. When the resources appear, open the `nanha-kadam-demo` Static Site and copy its public HTTPS URL. Open `nanha-kadam-api` → **Environment**, add `CORS_ALLOWED_ORIGINS` with that exact URL, and select **Save and deploy**. Enter the origin only, for example `https://nanha-kadam-demo.onrender.com`. If you also use a custom frontend domain, separate the two origins with a comma.
5. For optional live model responses, add your provider key to the **API** environment. The app defaults to `gemini,groq` in `LLM_PROVIDER_ORDER`. Set `GEMINI_API_KEY` or `GROQ_API_KEY` and, if needed, `GEMINI_MODEL` or `GROQ_MODEL` to a model available on your account. The built-in guides and deterministic responses work without a provider key. Provider quotas and costs are separate from Render.

See [Render’s Blueprint setup](https://render.com/docs/infrastructure-as-code#setup) and [free-tier limits](https://render.com/docs/free).

## Verify the deployment

1. Wait for the API and static site to show **Live**. Open the API URL with `/health` appended. On the first deploy, the API logs should also show a `Demo database` line with child counts. Subsequent starts report `already_seeded`.
2. Open the static site, choose **Ward 3**, and sign in with PIN `1234`. This public PIN is for the bundled synthetic demo. The hosted API disables the server-side demo reset so a visitor cannot erase the shared database through that endpoint.
3. Record a measurement against a demo child. Verify it syncs, then open the same profile in a second browser session to confirm the server retained it. Open Poochhiye and ask **कितने बच्चों का वजन 5 किलो से कम है?** to check that ward queries are reaching the hosted API.
4. After an online sign-in and initial load on the demo device, disconnect its network, reopen the PWA, and save a new demo measurement. Reconnect and check that the record syncs. Share the static site URL with the judges.

## Plan for the judging window

Render’s free API sleeps after 15 minutes without traffic and can take about a minute to wake up. Open `/health` and sign in shortly before presenting. The free database expires 30 days after creation. Use a fresh free database close enough to the event that it remains active throughout judging, and keep this public deployment on synthetic records. [Render free-tier limits](https://render.com/docs/free)
