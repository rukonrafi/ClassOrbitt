const { load } = require('./db');

const data = load();
const johnDoe = data.users.find(u => u.name === 'John Doe');
console.log('John Doe user:', JSON.stringify(johnDoe, null, 2));
