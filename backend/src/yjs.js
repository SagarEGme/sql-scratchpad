import * as Y from 'yjs';

const FRAME_YJS = 0x01;
const FRAME_JSON = 0x02;

// authorative y.doc on the server
const serverDoc = new Y.Doc();
const sqlText = serverDoc.getText('sql');
sqlText.insert(0,'SELECT * FROM users;')

