const STATE_LABEL = {
    off: 'Bridge is not running',
    on: 'No card',
    tag: 'Card on the reader',
    error: 'Reader failed',
    waiting: 'Waiting for the extension',
};

export function describeReading(message) {
    const state = Object.hasOwn(STATE_LABEL, message?.state) ? message.state : 'off';
    const text = typeof message?.text === 'string' ? message.text : '';
    const uid = typeof message?.uid === 'string' ? message.uid : '';
    const detail = typeof message?.detail === 'string' ? message.detail : '';
    let primary = text;
    if (!primary) {
        if (state === 'tag' && uid) primary = uid;
        else if (state === 'error') primary = detail || STATE_LABEL.error;
        else primary = STATE_LABEL[state];
    }
    const meta = [];
    const stateLabel = STATE_LABEL[state];
    if (stateLabel !== primary) meta.push(stateLabel);
    if (uid && uid !== primary) meta.push(uid);
    if (detail && detail !== primary && detail !== stateLabel) meta.push(detail);
    return {state, text, uid, detail, primary, stateLabel, meta: meta.join(' · ')};
}
