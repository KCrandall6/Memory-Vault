let mutations = 0;
let transfer = false;

async function runMutation(operation) {
  if (transfer) return { success: false, error: 'Wait for the library copy to finish before making changes.' };
  mutations += 1;
  try {
    return await operation();
  } finally {
    mutations -= 1;
  }
}

async function runTransfer(operation) {
  if (transfer || mutations) {
    return { success: false, error: 'Wait for the current library operation to finish, then try again.' };
  }
  transfer = true;
  try {
    return await operation();
  } finally {
    transfer = false;
  }
}

module.exports = { runMutation, runTransfer };
