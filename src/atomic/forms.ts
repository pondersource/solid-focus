const submitControl = 'button[type="submit"], input[type="submit"]';
const implicitSubmit = new Set(['text', 'search', 'url', 'tel', 'email', 'password', 'number']);

export function connectDriveForms(): void {
    // The sandbox suppresses native form submission before it fires the
    // submit event. Send that event to Aerogel's existing validation handler.
    // Listen on the frame's document to include dialogs teleported by Vue.
    document.addEventListener('click', (event) => {
        if (event.defaultPrevented || !(event.target instanceof Element)) return;

        const button = event.target.closest<HTMLButtonElement | HTMLInputElement>(submitControl);
        if (!button?.form || button.disabled) return;

        event.preventDefault();
        if (button.form.noValidate || button.formNoValidate || button.form.reportValidity()) {
            button.form.dispatchEvent(
                new SubmitEvent('submit', {
                    bubbles: true,
                    cancelable: true,
                    submitter: button,
                }),
            );
        }
    });

    document.addEventListener('keydown', (event) => {
        if (event.defaultPrevented || event.key !== 'Enter' || event.isComposing) return;

        const input = event.target;
        if (!(input instanceof HTMLInputElement) || !implicitSubmit.has(input.type)) return;

        const button = input.form?.querySelector<HTMLButtonElement | HTMLInputElement>(submitControl);
        if (!button) return;

        event.preventDefault();
        button.click();
    });
}
