/**
 * Asked before disconnecting when this browser holds the player's key, since
 * disconnecting removes it. Extensions and signer apps keep their own copy.
 */
import Modal from "./Modal";
import "./AnonymousModals.css";

export default function DisconnectModal({
  onBackUp,
  onDisconnect,
  onClose,
}: {
  onBackUp: () => void;
  onDisconnect: () => void;
  onClose: () => void;
}) {
  return (
    <Modal
      open
      title="Disconnect?"
      onClose={onClose}
      footer={
        <div className="wwz-modal-actions">
          <button className="wwz-modal-btn" type="button" onClick={onClose}>
            Cancel
          </button>
          <button className="wwz-modal-btn danger" type="button" onClick={onDisconnect}>
            Disconnect
          </button>
          <button className="wwz-modal-btn primary" type="button" onClick={onBackUp}>
            Back up key
          </button>
        </div>
      }
    >
      <p className="anon-modal-text">
        This removes your secret key from this browser. Without a backup, you
        can&apos;t sign in to this account again, and no one can reset it for you.
      </p>
    </Modal>
  );
}
