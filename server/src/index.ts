import 'dotenv/config';
import { app } from './app';
import { checkConfig } from './config';

checkConfig({ needsJwt: true });

const port = Number(process.env.PORT) || 3000;
app.listen(port, () => console.log(`server listening on ${port}`));