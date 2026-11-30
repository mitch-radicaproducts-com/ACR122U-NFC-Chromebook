export function describeReading(message) {
    const text = typeof message?.text === 'string' ? message.text : '';
    return {primary: text.trim() ? text : 'None'};
}
