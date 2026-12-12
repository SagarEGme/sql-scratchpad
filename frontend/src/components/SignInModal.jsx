import { useEffect, useState } from 'react';

export function SignInModal({ isOpen, currentUser, onClose, onSave }) {
  const [userCode, setUserCode] = useState(currentUser?.userCode || '');
  const [displayName, setDisplayName] = useState(currentUser?.displayName || '');
  const [validationError, setValidationError] = useState('');

  useEffect(() => {
    if (isOpen) {
      setUserCode(currentUser?.userCode || '');
      setDisplayName(currentUser?.displayName || '');
      setValidationError('');
    }
  }, [isOpen, currentUser]);

  if (!isOpen) {
    return null;
  }

  function handleSubmit(e) {
    e.preventDefault();
    const cleanedCode = userCode.trim().toUpperCase();
    if (!cleanedCode) {
      setValidationError('Please enter a user code.');
      return;
    }

    onSave({
      userCode: cleanedCode,
      displayName: displayName.trim() || cleanedCode
    });
    onClose();
  }

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="signin-modal-title"
      style={{
        position: 'fixed',
        inset: 0,
        backgroundColor: 'rgba(0, 0, 0, 0.45)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        zIndex: 50,
        padding: '16px'
      }}
    >
      <div
        style={{
          backgroundColor: '#fff',
          borderRadius: '8px',
          padding: '20px',
          width: '100%',
          maxWidth: '400px',
          boxShadow: '0 10px 30px rgba(0, 0, 0, 0.2)'
        }}
      >
        <h2 id="signin-modal-title" style={{ marginTop: 0, fontSize: '18px' }}>
          Dummy Sign-In (No Auth)
        </h2>
        <p style={{ fontSize: '13px', color: '#555', marginTop: 0 }}>
          Enter a user code to identify your scratchpad session. No permissions or checks are enforced.
        </p>

        <form onSubmit={handleSubmit}>
          <label style={{ display: 'block', fontSize: '13px', marginBottom: '4px' }}>
            User Code *
          </label>
          <input
            type="text"
            value={userCode}
            onChange={(e) => setUserCode(e.target.value)}
            placeholder="e.g. USR-101"
            autoFocus
            style={{
              width: '100%',
              boxSizing: 'border-box',
              padding: '8px 10px',
              fontFamily: 'monospace',
              marginBottom: '12px'
            }}
          />

          <label style={{ display: 'block', fontSize: '13px', marginBottom: '4px' }}>
            Display Name (Optional)
          </label>
          <input
            type="text"
            value={displayName}
            onChange={(e) => setDisplayName(e.target.value)}
            placeholder="e.g. Node Session A"
            style={{
              width: '100%',
              boxSizing: 'border-box',
              padding: '8px 10px',
              marginBottom: '12px'
            }}
          />

          {validationError && (
            <p style={{ color: '#b91c1c', fontSize: '13px', marginTop: 0 }}>{validationError}</p>
          )}

          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '8px', marginTop: '8px' }}>
            <button type="button" onClick={onClose}>
              Cancel
            </button>
            <button type="submit">Set User Code</button>
          </div>
        </form>
      </div>
    </div>
  );
}
