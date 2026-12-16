export const words = {
    en: { chat: 'Chat', close: 'Close chat', newChat: 'New conversation', send: 'Send message', stop: 'Stop response',
        support: 'Support', messages: 'Conversation', placeholder: 'Type your question…', loading: 'Loading chat…',
        replying: 'Assistant is replying…', answered: 'Reply ready.', offline: 'You are offline. Reconnect and try again.', stopped: 'Response stopped.',
        error: 'Chat is unavailable. Try again.', limited: 'Chat limit reached. Try again later.', retry: 'Retry',
        consent: 'I agree to share the details I enter with the business.', name: 'Name', email: 'Email',
        prepare: 'Open email draft', privacy: 'Privacy policy', sources: 'Sources', live: 'Development demo · Mock responses' },
    ur: { chat: 'چیٹ', close: 'چیٹ بند کریں', newChat: 'نئی گفتگو', send: 'پیغام بھیجیں', stop: 'جواب روکیں',
        support: 'مدد', messages: 'گفتگو', placeholder: 'اپنا سوال لکھیں…', loading: 'چیٹ لوڈ ہو رہی ہے…',
        replying: 'معاون جواب لکھ رہا ہے…', answered: 'جواب تیار ہے۔', offline: 'آپ آف لائن ہیں۔ دوبارہ کوشش کریں۔', stopped: 'جواب روک دیا گیا۔',
        error: 'چیٹ دستیاب نہیں۔ دوبارہ کوشش کریں۔', limited: 'چیٹ کی حد پوری ہو گئی ہے۔', retry: 'دوبارہ کوشش',
        consent: 'میں اپنی درج کردہ تفصیلات کاروبار کے ساتھ شیئر کرنے پر رضامند ہوں۔', name: 'نام', email: 'ای میل',
        prepare: 'ای میل کا مسودہ کھولیں', privacy: 'رازداری کی پالیسی', sources: 'ذرائع', live: 'ڈیولپمنٹ ڈیمو · فرضی جوابات' },
    'ur-Latn': { chat: 'Chat', close: 'Chat band karein', newChat: 'Nayi guftagu', send: 'Paigham bhejein', stop: 'Jawab rokein',
        support: 'Madad', messages: 'Guftagu', placeholder: 'Apna sawal likhein…', loading: 'Chat load ho rahi hai…',
        replying: 'Assistant jawab likh raha hai…', answered: 'Jawab tayyar hai.', offline: 'Aap offline hain. Dobara koshish karein.', stopped: 'Jawab rok diya gaya.',
        error: 'Chat dastiyab nahin. Dobara koshish karein.', limited: 'Chat ki had poori ho gayi hai.', retry: 'Dobara koshish',
        consent: 'Main apni darj karda maloomat business ke saath share karne par razamand hoon.', name: 'Naam', email: 'Email',
        prepare: 'Email draft kholein', privacy: 'Privacy policy', sources: 'Zaraye', live: 'Development demo · Farzi jawabat' },
};

Object.assign(words.en, {
    ai: 'AI assistant', agent: 'Human support', waiting: 'An agent has been requested. You can leave a message.',
    requestAgent: 'Talk to a person', conversationClosed: 'This conversation has ended. Start a new conversation to send a message.',
    agentReply: 'An agent replied', sending: 'Sending…', sent: 'Message sent.', expired: 'This session has expired. Open chat to start again.',
    share: 'Share contact details', next: 'Next', back: 'Back', phone: 'Phone', leadSaved: 'Your details were shared.',
    formChanged: 'The contact form changed. Review it and submit again.',
    missingLead: 'Check your details and complete the required fields.',
});
Object.assign(words.ur, {
    ai: 'اے آئی معاون', agent: 'انسانی معاونت', waiting: 'نمائندے کو درخواست بھیج دی گئی ہے۔ آپ پیغام چھوڑ سکتے ہیں۔',
    requestAgent: 'نمائندے سے بات کریں', conversationClosed: 'گفتگو ختم ہو گئی ہے۔ پیغام بھیجنے کے لیے نئی گفتگو شروع کریں۔',
    agentReply: 'نمائندے کا جواب آ گیا ہے', sending: 'بھیجا جا رہا ہے…', sent: 'پیغام بھیج دیا گیا۔', expired: 'سیشن ختم ہو گیا ہے۔ دوبارہ چیٹ کھولیں۔',
    share: 'رابطے کی تفصیلات شیئر کریں', next: 'آگے', back: 'پیچھے', phone: 'فون', leadSaved: 'آپ کی تفصیلات شیئر ہو گئی ہیں۔',
    formChanged: 'رابطے کا فارم بدل گیا ہے۔ اسے دیکھ کر دوبارہ بھیجیں۔',
    missingLead: 'اپنی تفصیلات دیکھیں اور لازمی خانے پُر کریں۔',
});
Object.assign(words['ur-Latn'], {
    ai: 'AI assistant', agent: 'Insani madad', waiting: 'Agent ko darkhwast bhej di gayi hai. Aap paigham chhor sakte hain.',
    requestAgent: 'Agent se baat karein', conversationClosed: 'Guftagu khatam ho gayi. Paigham ke liye nayi guftagu shuru karein.',
    agentReply: 'Agent ka jawab aa gaya', sending: 'Bheja ja raha hai…', sent: 'Paigham bhej diya gaya.', expired: 'Session khatam ho gaya. Dobara chat kholein.',
    share: 'Rabtay ki tafseel share karein', next: 'Agla', back: 'Peechay', phone: 'Phone', leadSaved: 'Aap ki tafseel share ho gayi hai.',
    formChanged: 'Rabtay ka form badal gaya hai. Dekh kar dobara bhejein.',
    missingLead: 'Tafseel check karein aur zaroori khanay bharein.',
});
