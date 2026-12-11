import {assert} from 'chai';
import {
    gatherFormDataFromElement,
    validateRequiredFields,
} from '@dbp-toolkit/form-elements/src/utils.js';
import MediaTransparencyModule from '../src/modules/mediaTransparencyForm.js';
import EthicsCommissionModule from '../src/modules/ethicsCommissionForm.js';
import {setFeatureFlag} from '@dbp-toolkit/common';

import '../src/dbp-formalize.js';
import '../src/dbp-formalize-manage-fields.js';
import {ManageForms, hasFormEditRight} from '../src/dbp-formalize-manage-forms';
import {ManageSubmissions} from '../src/dbp-formalize-manage-submissions.js';
import {FormSubmissions} from '../src/form-submissions.js';
import {ManageFormsOverviewPage} from '../src/manage-forms-overview-page.js';
import {ManageFormSubmissionsPage} from '../src/manage-form-submissions-page.js';
import {filterAvailableForms} from '../src/dbp-formalize-render-form.js';
import {FormLinksModal} from '../src/form-links-modal.js';
import {getFormRenderUrl, RENDER_FORM_ROUTING_NAME} from '../src/utils.js';
import {
    apiCreateForm,
    apiUpdateForm,
    apiDeleteSubmission,
    apiUpdateSubmissionTags,
    apiGetSubmittedSubmissionsCount,
    loadFormsSubmissionCounts,
    getListOfAllForms,
} from '../src/manage-forms-api.js';
import {SubmissionDataLoader} from '../src/submission-data-loader.js';
import {
    BaseFormElement,
    BaseObject,
    FILE_SECURITY_VALIDATION_ERROR_ID,
} from '../src/form/base-object.js';
import {
    AVAILABLE_FORMS_OVERVIEW_FEATURE_FLAG,
    isAvailableFormsOverviewEnabled,
} from '../src/feature-flags.js';
import {
    setDefaultSubmissionTableOrder,
    setSubmissionFormOptions,
} from '../src/manage-forms-table-config.js';
import {
    OVERVIEW_ACTION_PLACEMENTS,
    createDefaultManageFormsOverviewActions,
    createDefaultManageSubmissionsOverviewActions,
    createManageFormsOverviewActionContext,
    resolveManageFormsOverviewAction,
} from '../src/manage-forms-overview-actions.js';
import {ROUTING_URL_CHANGE_EVENT} from '../src/manage-forms-routing.js';
import {RowActionsMenu, createRowActionsMenu} from '../src/table-components.js';

customElements.define('test-manage-forms-overview-page', class extends ManageFormsOverviewPage {});
customElements.define('test-manage-forms', class extends ManageForms {});
customElements.define('test-manage-submissions', class extends ManageSubmissions {});
customElements.define('test-form-submissions', class extends FormSubmissions {});
customElements.define('test-form-links-modal', class extends FormLinksModal {});
customElements.define(
    'test-manage-form-submissions-page',
    class extends ManageFormSubmissionsPage {},
);
customElements.define('test-base-form-element', class extends BaseFormElement {});
const MediaTransparencyForm = new MediaTransparencyModule().getFormComponent();
customElements.define('test-media-transparency-form', class extends MediaTransparencyForm {});
const EthicsCommissionForm = new EthicsCommissionModule().getFormComponent();
customElements.define('test-ethics-commission-form', class extends EthicsCommissionForm {});
customElements.define('dbp-formalize-row-actions-menu', class extends RowActionsMenu {});

suite('Ethics form submission', () => {
    test('ignores duplicate submissions while a request is pending and allows retry', async () => {
        const form = document.createElement('test-ethics-commission-form');
        const event = new CustomEvent('DbpFormalizeFormSubmission', {
            detail: {submissionId: 'test-draft'},
        });
        let finishRequest;
        let requestCount = 0;
        form.submitForm = () => {
            requestCount++;
            return new Promise((resolve) => {
                finishRequest = resolve;
            });
        };

        const first = form.handleFormSubmission(event);
        assert.isTrue(form.isSubmissionPending);
        await form.handleFormSubmission(event);
        assert.equal(requestCount, 1);
        finishRequest();
        await first;
        assert.isFalse(form.isSubmissionPending);

        const retry = form.handleFormSubmission(event);
        assert.equal(requestCount, 2);
        finishRequest();
        await retry;
    });
});

/** Returns the row actions menu in a table row action container. */
const getRowActionsMenu = (container) =>
    [...container.children].find((element) => Array.isArray(element.options)) ?? null;

/** Returns the always visible action buttons in a table row action container. */
const getInlineRowActionButtons = (container) =>
    [...container.children].filter((element) => element.dataset.action);

/** Returns the IDs of the always visible action buttons of a table row. */
const getInlineRowActionIds = (container) =>
    getInlineRowActionButtons(container).map((button) => button.dataset.action);

/** Returns the options of the row actions menu in a table row action container. */
const getRowActions = (container) => getRowActionsMenu(container)?.options ?? [];

/** Returns the IDs of the actions in the row actions menu of a table row. */
const getRowActionIds = (container) => getRowActions(container).map(({value}) => value);

/** Runs an action of a table row like a click on its button or a selection in the menu. */
const runRowAction = (container, value) => {
    const button = getInlineRowActionButtons(container).find(
        (element) => element.dataset.action === value,
    );
    if (button) {
        button.click();
        return;
    }
    getRowActionsMenu(container).dispatchEvent(new CustomEvent('change', {detail: {value}}));
};

suite('manage-fields permissions', () => {
    test('should offer only permissions the current user may manage', () => {
        const host = document.createElement('dbp-formalize-manage-fields');
        host.createScopedElement = (name) => document.createElement(name);
        for (const [formActions, collectionActions, expected] of [
            [[], [], []],
            [['read', 'update'], ['update'], []],
            [['manage'], [], ['edit-form-permission']],
            [['read'], ['manage'], ['edit-collection-permission']],
            [['manage'], ['manage'], ['edit-form-permission', 'edit-collection-permission']],
        ]) {
            assert.deepEqual(
                getRowActionIds(
                    host.createFormActions({
                        form: {
                            identifier: 'form-id',
                            grantedFormActions: formActions,
                            grantedSubmissionCollectionActions: collectionActions,
                        },
                    }),
                ),
                expected,
            );
        }

        for (const actions of [undefined, ['read', 'update'], ['manage']]) {
            const item = {identifier: 'item-id', grantedActions: actions};
            assert.equal(
                getRowActionIds(host.createItemActions(item)).includes('edit-permission'),
                actions?.includes('manage') ?? false,
            );
        }
    });

    test('should open the shared dialog for the correct resource and reset its target', () => {
        const host = document.createElement('dbp-formalize-manage-fields');
        let opened = 0;
        const dialog = {open: () => opened++};
        host.renderRoot = {
            querySelector: (selector) =>
                selector === '#item-grant-permission-dialog' ? dialog : null,
        };
        const form = {
            identifier: 'form-id',
            grantedFormActions: ['manage'],
            grantedSubmissionCollectionActions: ['manage'],
        };

        host.editFormPermissions(form);
        assert.equal(dialog.resourceClassIdentifier, 'DbpRelayFormalizeForm');
        assert.equal(dialog.resourceIdentifier, 'form-id');
        assert.deepEqual(dialog.resourceIdentifiers, ['form-id']);

        host.editFormPermissions(form, true);
        assert.equal(dialog.resourceClassIdentifier, 'DbpRelayFormalizeSubmissionCollection');
        assert.equal(dialog.resourceIdentifier, 'form-id');

        host.editItemPermissions({identifier: 'item-id', grantedActions: ['manage']});
        assert.equal(dialog.resourceClassIdentifier, 'DbpRelayFormalizeSubmission');
        assert.equal(dialog.resourceIdentifier, 'item-id');
        assert.deepEqual(dialog.resourceIdentifiers, ['item-id']);
        assert.equal(opened, 3);
    });

    test('should not open permission editing without management rights or an identifier', () => {
        const host = document.createElement('dbp-formalize-manage-fields');
        let opened = 0;
        host.openPermissionDialog = () => opened++;
        host.editFormPermissions({identifier: 'form-id', grantedFormActions: ['update']});
        host.editFormPermissions({identifier: 'form-id', grantedFormActions: ['manage']}, true);
        host.editItemPermissions({identifier: 'item-id', grantedActions: ['update']});
        host.editFormPermissions(null);
        host.editItemPermissions(null);
        host.editFormPermissions({grantedFormActions: ['manage']});
        host.editItemPermissions({grantedActions: ['manage']});
        assert.equal(opened, 0);
    });

    test('should render the shared permission dialog with authentication and language', async () => {
        const host = document.createElement('dbp-formalize-manage-fields');
        host.isLoggedIn = () => true;
        host.isAuthPending = () => false;
        host.loading = false;
        host._hasLoadedForms = true;
        host.itemModules = [{}];
        host.syncTabulatorTable = async () => {};
        host.entryPointUrl = 'https://api.example.org';
        document.body.appendChild(host);
        try {
            await host.updateComplete;
            const dialog = host.shadowRoot.querySelector('#item-grant-permission-dialog');
            assert.isNotNull(dialog);
            assert.strictEqual(dialog.auth, host.auth);
            assert.equal(dialog.lang, host.lang);
            assert.equal(dialog.entryPointUrl, host.entryPointUrl);
            assert.equal(
                dialog.modalTitle,
                host._i18n.t('manage-forms.edit-permission-modal-title'),
            );
            assert.isEmpty(dialog.modalDescription);

            host._i18n.addResourceBundle(
                host.lang,
                'translation',
                {
                    'manage-fields': {
                        'edit-collection-permission-modal-title': 'Edit values permissions',
                        'edit-collection-permission-modal-description':
                            'Edit values for {{- formName}}',
                    },
                },
                true,
                true,
            );
            dialog.open = () => Promise.resolve();
            host.editFormPermissions(
                {
                    identifier: 'field-id',
                    name: 'Default name',
                    localizedNames: [{languageTag: host.lang, name: 'Localized field'}],
                    grantedSubmissionCollectionActions: ['manage'],
                },
                true,
            );
            await host.updateComplete;
            assert.equal(dialog.modalTitle, 'Edit values permissions');
            assert.equal(dialog.modalDescription, 'Edit values for Localized field');

            host.editItemPermissions({identifier: 'item-id', grantedActions: ['manage']});
            await host.updateComplete;
            assert.equal(
                dialog.modalTitle,
                host._i18n.t('manage-forms.edit-permission-modal-title'),
            );
            assert.isEmpty(dialog.modalDescription);
        } finally {
            host.remove();
        }
    });
});

suite('Out of Home owner fields', () => {
    let node;
    const otherOwner = 'Sonstiges';

    const settle = async () => {
        await node.updateComplete;
        await Promise.all(
            Array.from(node.shadowRoot.querySelectorAll('[name]')).map(
                (element) => element.updateComplete,
            ),
        );
    };

    const selectOwner = async (value) => {
        const dropdown = node.shadowRoot.querySelector('[name="mediumOwnersName"]');
        dropdown.value = value;
        dropdown.dispatchEvent(
            new CustomEvent('change', {
                detail: {fieldName: 'mediumOwnersName', value},
                bubbles: true,
                composed: true,
            }),
        );
        await settle();
    };

    setup(async () => {
        node = document.createElement('test-media-transparency-form');
        node.lang = 'en';
        await node._i18n.changeLanguage('en');
        node.formData = {
            category: 'Out of Home',
            advertisementSubcategory: 'Sonstiges',
            mediumOwnersName: 'Gazzetta GmbH',
            amountInEuro: '10,00',
            reportingDeadline: `${new Date().getFullYear()}/1`,
        };
        node.selectedCategory = 'Out of Home';
        node.conditionalFields.category = true;
        node.conditionalFields.advertisementSubcategory = true;
        // Exercise field validation and storage without attachment widgets.
        node.getFileGroupsFromSchema = () => [];
        document.body.appendChild(node);
        await settle();
    });

    teardown(() => node.remove());

    test('persists a listed owner in the primary field without medium fields', async () => {
        const form = node.shadowRoot.querySelector('form');
        const dropdown = form.querySelector('[name="mediumOwnersName"]');
        assert.equal(dropdown.label, "Media owner's name");
        assert.equal(dropdown.items[otherOwner], 'Other');
        assert.isNull(form.querySelector('[name="mediaName"]'));
        assert.isNull(form.querySelector('[name="otherMediumName"]'));
        assert.isNull(form.querySelector('[name="otherMediumOwnersName"]'));
        assert.isTrue(await validateRequiredFields(form));
        const data = gatherFormDataFromElement(form);
        node._cleanFormDataBeforeSubmit(data);
        assert.equal(data.mediumOwnersName, 'Gazzetta GmbH');
        assert.equal(data.otherMediumOwnersName, '');
        assert.notProperty(data, 'otherMediumOwnersNameCustom');
    });

    test('requires a separate custom name and persists Sonstiges as the owner selection', async () => {
        await selectOwner(otherOwner);
        const form = node.shadowRoot.querySelector('form');
        const input = form.querySelector('[name="otherMediumOwnersName"]');
        assert.isNotNull(input);
        assert.isTrue(input.hasAttribute('required'));
        assert.equal(input.label, 'Other media owner');
        assert.isFalse(await validateRequiredFields(form));
        input.value = 'Custom company';
        await input.updateComplete;
        assert.isTrue(await validateRequiredFields(form));
        const data = gatherFormDataFromElement(form);
        node._cleanFormDataBeforeSubmit(data);
        assert.equal(data.mediumOwnersName, otherOwner);
        assert.equal(data.otherMediumOwnersName, 'Custom company');
        assert.notProperty(data, 'otherMediumOwnersNameCustom');
    });

    test('clears custom text when switching back to a listed owner', async () => {
        await selectOwner(otherOwner);
        node.formData.otherMediumOwnersName = 'Stale custom name';
        await selectOwner('CompanyCode Werbe GmbH');
        assert.equal(node.formData.otherMediumOwnersName, '');
        assert.isNull(node.shadowRoot.querySelector('[name="otherMediumOwnersName"]'));
        const data = gatherFormDataFromElement(node.shadowRoot.querySelector('form'));
        node._cleanFormDataBeforeSubmit(data);
        assert.equal(data.mediumOwnersName, 'CompanyCode Werbe GmbH');
        assert.equal(data.otherMediumOwnersName, '');
    });

    test('rejects the unselected owner placeholder', async () => {
        await selectOwner('nothing-selected');
        const form = node.shadowRoot.querySelector('form');
        assert.isFalse(await validateRequiredFields(form));
        const data = gatherFormDataFromElement(form);
        node._cleanFormDataBeforeSubmit(data);
        assert.equal(data.mediumOwnersName, '');
    });

    test('reads a saved custom owner without inferring its type from the name', async () => {
        node.apiGetUserDetails = () => Promise.resolve({ok: true, json: () => Promise.resolve({})});
        node.data = {
            identifier: 'submission',
            dataFeedElement: JSON.stringify({
                ...node.formData,
                mediumOwnersName: otherOwner,
                otherMediumOwnersName: 'Saved custom company',
            }),
            submissionState: 4,
            grantedActions: [],
            tags: [],
            submittedFiles: [],
        };
        await node.processFormData();
        node.requestUpdate();
        await settle();
        assert.equal(node.shadowRoot.querySelector('[name="mediumOwnersName"]').value, otherOwner);
        assert.equal(
            node.shadowRoot.querySelector('[name="otherMediumOwnersName"]').value,
            'Saved custom company',
        );
        assert.notProperty(node.formData, 'otherMediumOwnersNameCustom');
    });

    test('shows a translated other-owner label and no medium fields in read-only mode', async () => {
        node.formData.mediumOwnersName = otherOwner;
        node.formData.otherMediumOwnersName = 'Custom company';
        node.formData.mediaName = 'Sonstiges';
        node.formData.otherMediumName = 'Hidden medium';
        node.readOnly = true;
        await settle();
        assert.isNull(node.shadowRoot.querySelector('[name="mediaName"]'));
        assert.isNull(node.shadowRoot.querySelector('[name="otherMediumName"]'));
        assert.equal(node.shadowRoot.querySelector('[name="mediumOwnersName"]').value, 'Other');
        assert.equal(
            node.shadowRoot.querySelector('[name="otherMediumOwnersName"]').value,
            'Custom company',
        );
        node.lang = 'de';
        await node._i18n.changeLanguage('de');
        node.requestUpdate();
        await settle();
        assert.equal(node.shadowRoot.querySelector('[name="mediumOwnersName"]').value, 'Sonstiges');
    });

    test('clears both owner fields on subtype and category changes', async () => {
        node.formData.otherMediumOwnersName = 'Stale custom name';
        const subtype = node.shadowRoot.querySelector('[name="advertisementSubcategory"]');
        subtype.value = 'Plakat';
        subtype.dispatchEvent(
            new CustomEvent('change', {
                detail: {fieldName: 'advertisementSubcategory', value: 'Plakat'},
                bubbles: true,
                composed: true,
            }),
        );
        await settle();
        assert.equal(node.formData.mediumOwnersName, '');
        assert.equal(node.formData.otherMediumOwnersName, '');
        assert.property(node.getOutOfHomeOwnerItems(), 'Ankünder GmbH');
        node.formData.mediumOwnersName = 'Ankünder GmbH';
        const category = node.shadowRoot.querySelector('[name="category"]');
        category.value = 'Print';
        category.dispatchEvent(
            new CustomEvent('change', {
                detail: {fieldName: 'category', value: 'Print'},
                bubbles: true,
                composed: true,
            }),
        );
        await settle();
        assert.equal(node.formData.mediumOwnersName, '');
        assert.equal(node.formData.otherMediumOwnersName, '');
        assert.isNotNull(node.shadowRoot.querySelector('[name="mediaName"]'));
    });
});

suite('available forms feature flag', () => {
    teardown(() => {
        setFeatureFlag(AVAILABLE_FORMS_OVERVIEW_FEATURE_FLAG, false);
    });

    test('is disabled by default and can be enabled', () => {
        setFeatureFlag(AVAILABLE_FORMS_OVERVIEW_FEATURE_FLAG, false);
        assert.isFalse(isAvailableFormsOverviewEnabled());

        setFeatureFlag(AVAILABLE_FORMS_OVERVIEW_FEATURE_FLAG, true);
        assert.isTrue(isAvailableFormsOverviewEnabled());
    });

    test('controls whether the render-form menu entry is disabled', () => {
        const shell = document.createElement('dbp-formalize');
        shell.routes = ['render-form'];
        shell.metadata = {
            'render-form': {
                required_roles: [],
                visible: true,
                disabled: true,
                feature_flag: AVAILABLE_FORMS_OVERVIEW_FEATURE_FLAG,
            },
        };

        setFeatureFlag(AVAILABLE_FORMS_OVERVIEW_FEATURE_FLAG, false);
        shell._updateVisibleRoutes();
        assert.isTrue(shell.visibleRoutes[0].disabled);

        setFeatureFlag(AVAILABLE_FORMS_OVERVIEW_FEATURE_FLAG, true);
        shell._updateVisibleRoutes();
        assert.isFalse(shell.visibleRoutes[0].disabled);
    });

    test('keeps the activity metadata in sync with the feature flag', () => {
        const shell = document.createElement('dbp-formalize');
        shell.routes = ['render-form'];
        shell.metadata = {
            'render-form': {
                required_roles: [],
                visible: true,
                disabled: true,
                feature_flag: AVAILABLE_FORMS_OVERVIEW_FEATURE_FLAG,
            },
        };

        // The app-shell restores the metadata default when switching away from an activity,
        // so the metadata has to reflect the feature flag, not the original default
        setFeatureFlag(AVAILABLE_FORMS_OVERVIEW_FEATURE_FLAG, true);
        shell._updateVisibleRoutes();
        assert.isFalse(shell.metadata['render-form'].disabled);

        setFeatureFlag(AVAILABLE_FORMS_OVERVIEW_FEATURE_FLAG, false);
        shell._updateVisibleRoutes();
        assert.isTrue(shell.metadata['render-form'].disabled);
    });

    test('leaves activities without the feature flag untouched', () => {
        const shell = document.createElement('dbp-formalize');
        shell.routes = ['welcome', 'manage-forms'];
        shell.metadata = {
            welcome: {required_roles: [], visible: true},
            'manage-forms': {required_roles: [], visible: true, disabled: true},
        };

        setFeatureFlag(AVAILABLE_FORMS_OVERVIEW_FEATURE_FLAG, true);
        shell._updateVisibleRoutes();
        assert.isTrue(shell.metadata['manage-forms'].disabled);
        assert.isUndefined(shell.metadata['welcome'].disabled);
    });
});

suite('render-form menu item', () => {
    teardown(() => {
        setFeatureFlag(AVAILABLE_FORMS_OVERVIEW_FEATURE_FLAG, false);
    });

    const createRenderForm = () => {
        const node = document.createElement('dbp-formalize-render-form');
        const events = [];
        node.addEventListener('dbp-app-shell-activity-enabled', (event) =>
            events.push(event.detail),
        );
        return {node, events};
    };

    test('is enabled while a form is rendered', () => {
        setFeatureFlag(AVAILABLE_FORMS_OVERVIEW_FEATURE_FLAG, false);
        const {node, events} = createRenderForm();
        node.formUrlSlug = 'exam';

        node.updateActivityEnabledState();

        assert.deepEqual(events, [{name: RENDER_FORM_ROUTING_NAME, enabled: true}]);
    });

    test('is disabled without a form and without the available forms overview', () => {
        setFeatureFlag(AVAILABLE_FORMS_OVERVIEW_FEATURE_FLAG, false);
        const {node, events} = createRenderForm();
        node.formUrlSlug = '';

        node.updateActivityEnabledState();

        assert.deepEqual(events, [{name: RENDER_FORM_ROUTING_NAME, enabled: false}]);
    });

    test('stays enabled on the available forms overview', () => {
        setFeatureFlag(AVAILABLE_FORMS_OVERVIEW_FEATURE_FLAG, true);
        const {node, events} = createRenderForm();
        node.formUrlSlug = '';

        node.updateActivityEnabledState();

        assert.deepEqual(events, [{name: RENDER_FORM_ROUTING_NAME, enabled: true}]);
    });

    test('is updated even if the form slug did not change', () => {
        setFeatureFlag(AVAILABLE_FORMS_OVERVIEW_FEATURE_FLAG, false);
        const {node, events} = createRenderForm();
        node.routingUrl = '/exam';
        node.formUrlSlug = 'exam';

        node.updateFormUrlSlug();

        assert.deepEqual(events, [{name: RENDER_FORM_ROUTING_NAME, enabled: true}]);
    });

    test('the app-shell keeps the activity state when recalculating the routes', () => {
        setFeatureFlag(AVAILABLE_FORMS_OVERVIEW_FEATURE_FLAG, false);
        const shell = document.createElement('dbp-formalize');
        shell.routes = [RENDER_FORM_ROUTING_NAME];
        shell.metadata = {
            [RENDER_FORM_ROUTING_NAME]: {
                required_roles: [],
                visible: true,
                disabled: true,
                feature_flag: AVAILABLE_FORMS_OVERVIEW_FEATURE_FLAG,
            },
        };

        shell._updateVisibleRoutes();
        assert.isTrue(shell.visibleRoutes[0].disabled);

        shell._handleActivityEnabled(
            new CustomEvent('dbp-app-shell-activity-enabled', {
                detail: {name: RENDER_FORM_ROUTING_NAME, enabled: true},
            }),
        );
        assert.isFalse(shell.visibleRoutes[0].disabled);

        shell._updateVisibleRoutes();
        assert.isFalse(shell.visibleRoutes[0].disabled);
    });
});

suite('available forms', () => {
    const formIdentifiers = {
        exam: 'exam-id',
        course: 'course-id',
    };

    test('only includes supported forms that the user can submit', () => {
        const forms = filterAvailableForms(
            [
                {
                    identifier: 'exam-id',
                    name: 'Exam',
                    localizedNames: [{languageTag: 'de', name: 'Prüfung'}],
                    grantedFormActions: ['create_submissions'],
                },
                {
                    identifier: 'course-id',
                    name: 'Course',
                    grantedFormActions: ['read'],
                },
                {
                    identifier: 'unsupported-id',
                    name: 'Unsupported',
                    grantedFormActions: ['manage'],
                },
            ],
            formIdentifiers,
            'de',
        );

        assert.deepEqual(forms, [
            {
                identifier: 'exam-id',
                name: 'Prüfung',
                slug: 'exam',
            },
        ]);
    });

    test('applies frontend key allow and deny lists', () => {
        const entries = [
            {
                identifier: 'exam-id',
                name: 'Exam',
                frontendKey: 'exam',
                grantedSubmissionCollectionActions: ['manage'],
            },
            {
                identifier: 'course-id',
                name: 'Course',
                frontendKey: 'course',
                grantedSubmissionCollectionActions: ['create_submissions'],
            },
        ];

        assert.deepEqual(filterAvailableForms(entries, formIdentifiers, 'en', ['exam'], []), [
            {identifier: 'exam-id', name: 'Exam', slug: 'exam'},
        ]);
        assert.deepEqual(filterAvailableForms(entries, formIdentifiers, 'en', [], ['exam']), [
            {identifier: 'course-id', name: 'Course', slug: 'course'},
        ]);
    });

    test('configures a sortable name and action column for the available forms table', () => {
        const node = document.createElement('dbp-formalize-render-form');
        node.availableForms = [{identifier: 'exam-id', name: 'Exam', slug: 'exam'}];

        const options = node.getAvailableFormsTableOptions();

        assert.equal(options.data, node.availableForms);
        assert.deepInclude(options.columns[0], {
            field: 'name',
            sorter: 'string',
        });
        assert.deepInclude(options.columns[3], {
            field: 'actionButton',
            formatter: 'html',
            headerSort: false,
        });
    });

    test('opens a form from its table action', () => {
        const node = document.createElement('dbp-formalize-render-form');
        const calls = [];
        node.sendSetPropertyEvent = (...args) => calls.push(args);
        node.createScopedElement = () => document.createElement('button');

        const action = node.createAvailableFormAction({slug: 'exam'});
        action.firstElementChild.dispatchEvent(new Event('click'));

        assert.deepEqual(calls, [['routing-url', '/exam', true]]);
    });

    test('searches and resets the available forms table', () => {
        const node = document.createElement('dbp-formalize-render-form');
        const calls = [];
        const input = {value: '  exam  ', focus: () => calls.push(['focus'])};
        const table = {
            setFilter: (...args) => calls.push(['setFilter', ...args]),
            clearFilter: () => calls.push(['clearFilter']),
        };
        node.getAvailableFormsSearchInput = () => input;
        node.getAvailableFormsTable = () => table;

        node.handleAvailableFormsSearch({preventDefault: () => calls.push(['preventDefault'])});
        node.handleAvailableFormsSearchReset();

        assert.deepEqual(calls, [
            ['preventDefault'],
            ['setFilter', [[{field: 'name', type: 'like', value: 'exam'}]]],
            ['clearFilter'],
            ['focus'],
        ]);
        assert.equal(input.value, '');
    });

    test('explicitly builds the table after it is rendered', async () => {
        const node = document.createElement('dbp-formalize-render-form');
        const calls = [];
        const table = {
            updateComplete: Promise.resolve(),
            options: null,
            data: [],
            tabulatorTable: null,
            tableReady: false,
            tableBuilding: false,
            buildTable: () => calls.push('build'),
        };
        node.availableForms = [{name: 'Exam'}];
        node.availableFormsTableOptions = {data: node.availableForms};
        node.getAvailableFormsTable = () => table;

        node.rebuildAvailableFormsTable();
        await table.updateComplete;

        assert.equal(table.options, node.availableFormsTableOptions);
        assert.equal(table.data, node.availableForms);
        assert.deepEqual(calls, ['build']);
    });
});

suite('shared submission loading', () => {
    let originalFetch;
    let loader;
    let host;
    let requests;
    const response = (members, next = null) => ({
        ok: true,
        json: () =>
            Promise.resolve({
                'hydra:member': members,
                'hydra:view': next ? {'hydra:next': next} : {},
            }),
    });

    setup(() => {
        originalFetch = window.fetch;
        loader = new SubmissionDataLoader();
        host = {
            entryPointUrl: 'https://api.example.com',
            auth: {token: 'token', 'user-id': 'user-1'},
            activeFormId: 'form-1',
            submissionDataLoader: loader,
            _i18n: {t: (key) => key},
        };
        requests = [];
        window.fetch = (url, options) => {
            requests.push({url, options});
            return Promise.resolve(
                response([
                    {identifier: `submission-${requests.length}`, submissionState: 4, tags: []},
                ]),
            );
        };
    });

    teardown(() => {
        loader.invalidate();
        window.fetch = originalFetch;
    });

    test('shares the complete paginated response between concurrent counting and opening', async () => {
        window.fetch = (url, options) => {
            requests.push({url, options});
            return Promise.resolve(
                url.includes('page=2')
                    ? response([{submissionState: 1}, {submissionState: 4}])
                    : response(
                          [{submissionState: 4}],
                          '/formalize/submissions?formIdentifier=form-1&page=2',
                      ),
            );
        };
        const count = apiGetSubmittedSubmissionsCount(host, 'form-1');
        const collection = loader.load({...host}, 'form-1', {reuseRecent: true});
        const [total, {data}] = await Promise.all([count, collection]);
        assert.equal(total, 2);
        assert.lengthOf(data['hydra:member'], 3);
        assert.lengthOf(requests, 2);
    });

    test('reuses a recent count response once without exposing mutable cached data', async () => {
        const first = await loader.load(host, 'form-1', {remember: true});
        first.data['hydra:member'][0].tags.push('changed');
        const opened = await loader.load(host, 'form-1', {reuseRecent: true});
        assert.lengthOf(requests, 1);
        assert.deepEqual(opened.data['hydra:member'][0].tags, []);
        await loader.load(host, 'form-1', {reuseRecent: true});
        assert.lengthOf(requests, 2);
    });

    test('different forms retain separate collection requests', async () => {
        await Promise.all([
            loader.load(host, 'form-1', {reuseRecent: true}),
            loader.load(host, 'form-2', {reuseRecent: true}),
        ]);
        assert.lengthOf(requests, 2);
        assert.equal(new URL(requests[0].url).searchParams.get('formIdentifier'), 'form-1');
        assert.equal(new URL(requests[1].url).searchParams.get('formIdentifier'), 'form-2');
    });

    test('refreshing overview counts requests fresh data', async () => {
        await apiGetSubmittedSubmissionsCount(host, 'form-1');
        await apiGetSubmittedSubmissionsCount(host, 'form-1');
        const opened = await loader.load(host, 'form-1', {reuseRecent: true});
        assert.lengthOf(requests, 2);
        assert.equal(opened.data['hydra:member'][0].identifier, 'submission-2');
    });

    test('a background count can reuse a table response, but an overview refresh cannot', async () => {
        await loader.load(host, 'form-1', {reuseRecent: true, remember: true});
        assert.equal(await apiGetSubmittedSubmissionsCount(host, 'form-1', {reuseRecent: true}), 1);
        assert.lengthOf(requests, 1);
        await loader.load(host, 'form-1', {reuseRecent: true, remember: true});
        await apiGetSubmittedSubmissionsCount(host, 'form-1');
        assert.lengthOf(requests, 3);
    });

    test('does not reuse expired count responses', async () => {
        let now = 0;
        loader = new SubmissionDataLoader({now: () => now});
        host.submissionDataLoader = loader;
        await loader.load(host, 'form-1', {remember: true});
        now = 30001;
        await loader.load(host, 'form-1', {reuseRecent: true});
        assert.lengthOf(requests, 2);
    });

    test('isolates count responses by token, user, and API endpoint', async () => {
        await loader.load(host, 'form-1', {remember: true});
        host.auth = {...host.auth, token: 'new-token'};
        await loader.load(host, 'form-1', {reuseRecent: true});
        assert.lengthOf(requests, 2);
        await loader.load(host, 'form-1', {remember: true});
        host.auth = {...host.auth, 'user-id': 'user-2'};
        await loader.load(host, 'form-1', {reuseRecent: true});
        assert.lengthOf(requests, 4);
        await loader.load(host, 'form-1', {remember: true});
        host.entryPointUrl = 'https://other.example.com';
        await loader.load(host, 'form-1', {reuseRecent: true});
        assert.lengthOf(requests, 6);
    });

    test('failed shared requests can be retried', async () => {
        window.fetch = (url, options) => {
            requests.push({url, options});
            return Promise.resolve(requests.length === 1 ? {ok: false, status: 503} : response([]));
        };
        const results = await Promise.allSettled([
            loader.load(host, 'form-1', {remember: true}),
            loader.load(host, 'form-1', {reuseRecent: true}),
        ]);
        assert.isTrue(results.every(({status}) => status === 'rejected'));
        await loader.load(host, 'form-1', {reuseRecent: true});
        assert.lengthOf(requests, 2);
    });

    test('invalidating a pending response cannot replace a newer cached response', async () => {
        let release;
        window.fetch = (url, options) => {
            requests.push({url, options});
            if (requests.length === 1)
                return new Promise((resolve) => {
                    release = resolve;
                });
            return Promise.resolve(response([{identifier: 'new'}]));
        };
        const pending = loader.load(host, 'form-1', {remember: true});
        loader.invalidate('form-1');
        await loader.load(host, 'form-1', {remember: true});
        release(response([{identifier: 'old'}]));
        await pending;
        const opened = await loader.load(host, 'form-1', {reuseRecent: true});
        assert.equal(opened.data['hydra:member'][0].identifier, 'new');
        assert.lengthOf(requests, 2);
    });

    test('successful tagging and deletion invalidate cached count responses', async () => {
        await loader.load(host, 'form-1', {remember: true});
        assert.isTrue(await apiUpdateSubmissionTags(host, 'submission-1', ['tag']));
        await loader.load(host, 'form-1', {remember: true});
        assert.isTrue(await apiDeleteSubmission(host, 'submission-1'));
        await loader.load(host, 'form-1', {reuseRecent: true});
        assert.lengthOf(
            requests.filter(({options}) => options.method === 'GET'),
            3,
        );
    });

    test('shares concurrent forms requests, but permits a later refresh', async () => {
        const activity = document.createElement('test-manage-submissions');
        activity.entryPointUrl = host.entryPointUrl;
        activity.auth = host.auth;
        window.fetch = (url, options) => {
            requests.push({url, options});
            return Promise.resolve(response([]));
        };
        const first = getListOfAllForms(activity);
        const second = getListOfAllForms(activity);
        assert.strictEqual(first, second);
        await Promise.all([first, second]);
        assert.lengthOf(requests, 1);
        await getListOfAllForms(activity);
        assert.lengthOf(requests, 2);
    });

    test('shares form preparation while a refreshed entry for the same form is loading', async () => {
        const component = document.createElement('test-form-submissions');
        component.auth = host.auth;
        component.form = {formId: 'form-1'};
        let release;
        let preparations = 0;
        component.loadSubmissionsForForm = () => {
            preparations++;
            return new Promise((resolve) => {
                release = resolve;
            });
        };
        const first = component.loadSubmissions();
        component.form = {...component.form};
        const second = component.loadSubmissions();
        assert.strictEqual(first, second);
        assert.equal(preparations, 1);
        release();
        await Promise.all([first, second]);
        const refreshed = component.loadSubmissions();
        release();
        await refreshed;
        assert.equal(preparations, 2);
    });

    test('an old forms response cannot replace a newer session response', async () => {
        const activity = document.createElement('test-manage-submissions');
        activity.entryPointUrl = host.entryPointUrl;
        activity.auth = host.auth;
        activity.createScopedElement = (name) => document.createElement(name);
        let release;
        const form = (identifier) => ({identifier, name: identifier, localizedNames: []});
        window.fetch = (url, options) => {
            requests.push({url, options});
            if (requests.length === 1) {
                return new Promise((resolve) => {
                    release = resolve;
                });
            }
            return Promise.resolve(response([form('new-form')]));
        };
        const old = getListOfAllForms(activity);
        activity.auth = {token: 'new-token', 'user-id': 'user-2'};
        await getListOfAllForms(activity);
        release(response([form('old-form')]));
        await old;
        assert.deepEqual(
            activity.allForms.map(({formId}) => formId),
            ['new-form'],
        );
        assert.lengthOf(requests, 2);
    });

    test('new-session counts do not wait for or get overwritten by old-session counts', async () => {
        host.allForms = [{formId: 'form-1'}];
        host.forms = new Map([['form-1', {grantedSubmissionCollectionActions: ['read']}]]);
        host.formsSubmissionCounts = new Map([['form-1', 9]]);
        host.showFormsTable = true;
        let release;
        window.fetch = (url, options) => {
            requests.push({url, options});
            if (requests.length === 1)
                return new Promise((resolve) => {
                    release = resolve;
                });
            return Promise.resolve(response([{submissionState: 4}]));
        };
        const old = loadFormsSubmissionCounts(host);
        host.auth = {token: 'new-token', 'user-id': 'user-2'};
        await loadFormsSubmissionCounts(host);
        release(response([{submissionState: 4}, {submissionState: 4}]));
        await old;
        assert.equal(host.formsSubmissionCounts.get('form-1'), 1);
        assert.lengthOf(requests, 2);
    });
});

suite('submission search performance', () => {
    let host;
    let inputs;
    let columns;
    let operators;
    let calls;

    const waitForSearch = () => new Promise((resolve) => setTimeout(resolve, 300));
    const search = (state, debounce = true) =>
        host.handleSubmissionSearch({detail: {state, debounce}});

    setup(() => {
        host = document.createElement('test-form-submissions');
        host.routingUrl = '/form';
        host.handleSubmissionsChanged = () => {};
        inputs = {};
        columns = {};
        operators = {};
        calls = [];
        for (const state of ['draft', 'submitted']) {
            inputs[state] = document.createElement('input');
            columns[state] = document.createElement('select');
            columns[state].add(new Option('All', 'all'));
            columns[state].add(new Option('Name', 'name'));
            operators[state] = document.createElement('select');
            operators[state].add(new Option('Like', 'like'));
            operators[state].add(new Option('Starts', 'starts'));
            host.submissionTables[state] = {
                identifier: `table-${state}`,
                paginationSize: 5,
                getColumnsFields: () => ['name', 'description', 'htmlButtons'],
                setFilter: (filters) => calls.push([state, 'filter', filters]),
                clearFilter: () => calls.push([state, 'clear']),
                tabulatorTable: {
                    deselectRow: () => calls.push([state, 'deselect']),
                    getRows: () => [],
                    getPageSize: () => 5,
                    getPage: () => 1,
                    setPageSize: (size) => Promise.resolve(calls.push([state, 'page-size', size])),
                    setPage: (page) => Promise.resolve(calls.push([state, 'page', page])),
                },
            };
        }
        host.getSubmissionsPage = () => ({
            getSearchbar: (state) => inputs[state],
            getSearchSelect: (state) => columns[state],
            getSearchOperator: (state) => operators[state],
        });
    });

    teardown(() => {
        host.cancelPendingSearches();
        host.remove();
    });

    test('coalesces typing into one filter pass using the latest input', async () => {
        for (const value of ['A', 'Al', 'Alice']) {
            inputs.submitted.value = value;
            search('submitted');
        }
        assert.isEmpty(calls);
        await waitForSearch();
        assert.deepEqual(calls, [
            ['submitted', 'deselect'],
            [
                'submitted',
                'filter',
                [
                    [
                        {field: 'name', type: 'like', value: 'Alice'},
                        {field: 'description', type: 'like', value: 'Alice'},
                    ],
                ],
            ],
        ]);
        assert.equal(host.routingUrl, '/form?submitted-search=Alice');
    });

    test('shows all 100 rows of a wide submissions page and searches in one deferred pass', async function () {
        this.timeout(30000);
        const fields = Array.from({length: 150}, (_, index) => `field${index}`);
        const data = Array.from({length: 500}, (_, row) => ({
            dateCreated: '2026-11-17',
            ...Object.fromEntries(fields.map((field) => [field, `${field} submission ${row}`])),
        }));
        data[499].optionalField = 'Only present in the last submission';
        const page = document.createElement('test-manage-form-submissions-page');
        page.showSubmissionTables = true;
        page.enabledStates = {draft: false, submitted: true};
        setSubmissionFormOptions(host, 'submitted');
        page.optionsSubmissions = {
            draft: {},
            submitted: {...host.options_submissions.submitted, data},
        };
        document.body.appendChild(page);
        try {
            await page.updateComplete;
            const component = page.shadowRoot.querySelector(
                '#tabulator-table-submissions-submitted',
            );
            component.paginationEnabled = true;
            await component.updateComplete;
            await new Promise((resolve) => {
                component.addEventListener('dbp-tabulator-table-built', resolve, {once: true});
                component.buildTable();
            });
            const table = component.tabulatorTable;
            const pageSize = component.shadowRoot.querySelector('.tabulator-page-size');
            pageSize.value = '100';
            pageSize.dispatchEvent(new Event('change', {bubbles: true}));
            assert.equal(table.getPageSize(), 100);
            assert.isOk(table.getColumn('optionalField'));
            await table.hideColumn('field149');
            let filterPasses = 0;
            table.on('dataFiltering', () => filterPasses++);
            host.submissionTables.submitted = component;
            // Broad matches retain a full page of 100 rows.
            inputs.submitted.value = 'submission';
            search('submitted');
            assert.equal(filterPasses, 0);
            await waitForSearch();
            assert.equal(filterPasses, 1);
            assert.equal(host.visibleRowCount.submitted, 500);
            assert.equal(table.getPageSize(), 100);
            const holder = component.shadowRoot.querySelector('.tabulator-tableholder');
            assert.lengthOf(holder.querySelectorAll('.tabulator-row'), 100);
            assert.notEqual(getComputedStyle(holder).overflowY, 'scroll');
            assert.isAtMost(holder.scrollHeight - holder.clientHeight, 1);
            assert.isAbove(holder.scrollWidth, holder.clientWidth);
            holder.scrollLeft = 100;
            assert.isAbove(holder.scrollLeft, 0);
            holder.scrollLeft = 0;

            // The header checkbox selects the current page, not every matching row.
            component.shadowRoot.querySelector('.tabulator-header input[type="checkbox"]').click();
            assert.lengthOf(table.getSelectedRows(), 100);
            assert.lengthOf(table.getData('active'), 500);
            await table.setPage(2);
            assert.lengthOf(holder.querySelectorAll('.tabulator-row'), 100);
            assert.include(table.getRows('display')[0].getData().field0, 'submission 100');
            filterPasses = 0;
            for (const value of ['field149', 'field149 submission', 'field149 submission 499']) {
                inputs.submitted.value = value;
                search('submitted');
            }
            assert.equal(filterPasses, 0);
            await waitForSearch();
            assert.equal(filterPasses, 1);
            assert.equal(host.visibleRowCount.submitted, 1);
            assert.equal(table.getData('active')[0].field149, 'field149 submission 499');
            assert.lengthOf(holder.querySelectorAll('.tabulator-row'), 1);
            assert.isAtMost(holder.scrollHeight - holder.clientHeight, 1);
        } finally {
            page.remove();
        }
    });

    test('keeps draft and submitted debounce timers independent', async () => {
        inputs.draft.value = 'Draft';
        inputs.submitted.value = 'Submitted';
        search('draft');
        search('submitted');
        await waitForSearch();
        assert.lengthOf(
            calls.filter(([, action]) => action === 'filter'),
            2,
        );
        assert.include(host.routingUrl, 'draft-search=Draft');
        assert.include(host.routingUrl, 'submitted-search=Submitted');
    });

    test('explicit search cancels pending typing and applies column/operator changes', async () => {
        inputs.submitted.value = 'Alice';
        search('submitted');
        columns.submitted.value = 'name';
        operators.submitted.value = 'starts';
        search('submitted', false);
        assert.deepInclude(calls, [
            'submitted',
            'filter',
            [{field: 'name', type: 'starts', value: 'Alice'}],
        ]);
        await waitForSearch();
        assert.lengthOf(
            calls.filter(([, action]) => action === 'filter'),
            1,
        );
    });

    test('Enter applies search immediately without a later duplicate', async () => {
        inputs.submitted.classList.add('searchbar');
        inputs.submitted.setAttribute('data-state', 'submitted');
        inputs.submitted.value = 'Alice';
        search('submitted');
        host.handleKeyEvents({
            key: 'Enter',
            composedPath: () => [inputs.submitted],
            preventDefault: () => {},
        });
        assert.lengthOf(
            calls.filter(([, action]) => action === 'filter'),
            1,
        );
        await waitForSearch();
        assert.lengthOf(
            calls.filter(([, action]) => action === 'filter'),
            1,
        );
    });

    test('reset and disconnect cancel pending searches', async () => {
        inputs.submitted.value = 'Alice';
        search('submitted');
        host.clearAllFilters('submitted');
        inputs.draft.value = 'Draft';
        search('draft');
        host.disconnectedCallback();
        await waitForSearch();
        assert.deepEqual(calls, [['submitted', 'clear']]);
        assert.isFalse(host.searchIsActive.submitted);
    });

    test('form changes cancel pending searches', async () => {
        inputs.submitted.value = 'Alice';
        search('submitted');
        host.form = {formId: 'other-form'};
        host.willUpdate(new Map([['form', null]]));
        await waitForSearch();
        assert.isEmpty(calls);
    });

    test('does not restore locally applied URLs, but restores external navigation', async () => {
        document.body.appendChild(host);
        await host.updateComplete;
        host.showSubmissionTables = true;
        let restores = 0;
        host.restoreVisibleTableState = () => restores++;
        inputs.submitted.value = 'Alice';
        search('submitted', false);
        await host.updateComplete;
        assert.equal(restores, 0);
        host.routingUrl = '/form?submitted-search=Bob';
        await host.updateComplete;
        assert.equal(restores, 1);
    });

    test('URL restoration skips unchanged filters and pagination without deselecting rows', async () => {
        document.body.appendChild(host);
        await host.updateComplete;
        inputs.submitted.value = 'Alice';
        search('submitted', false);
        calls.length = 0;
        await host.restoreSubmissionTableState('submitted');
        assert.isEmpty(calls);

        host.routingUrl = '/form?submitted-search=Bob&submitted-page=2&submitted-page-size=10';
        await host.restoreSubmissionTableState('submitted');
        assert.deepInclude(calls, ['submitted', 'page-size', 10]);
        assert.deepInclude(calls, ['submitted', 'page', 2]);
        assert.lengthOf(
            calls.filter(([, action]) => action === 'filter'),
            1,
        );

        calls.length = 0;
        search('submitted', false);
        assert.isEmpty(calls);
        assert.include(host.routingUrl, 'submitted-page=2');

        // A rebuilt table still needs the same search applied to its new instance.
        calls.length = 0;
        host.submissionTables.submitted.tabulatorTable = {
            ...host.submissionTables.submitted.tabulatorTable,
        };
        host.filterTable('submitted', false);
        assert.lengthOf(
            calls.filter(([, action]) => action === 'filter'),
            1,
        );
    });
});

suite('submission error handling', () => {
    test('should show a localized message for rejected files', async () => {
        const element = document.createElement('test-base-form-element');
        await element._i18n.changeLanguage('en');
        let notificationDetail;
        const notificationHandler = (event) => {
            notificationDetail = event.detail;
            event.preventDefault();
        };
        window.addEventListener('dbp-notification-send', notificationHandler);

        try {
            await element.displayErrors({
                status: 400,
                json: () =>
                    Promise.resolve({
                        'relay:errorId': FILE_SECURITY_VALIDATION_ERROR_ID,
                        'relay:errorDetails': [
                            'clamav_check: Virus detected in application.pdf: test-signature',
                        ],
                    }),
            });
        } finally {
            window.removeEventListener('dbp-notification-send', notificationHandler);
        }

        assert.equal(notificationDetail?.type, 'danger');
        assert.equal(
            notificationDetail?.body,
            'One or more files were rejected by the security scan. Remove or replace them and try again.',
        );
        assert.notInclude(notificationDetail?.body, 'test-signature');
    });
});

suite('manage forms table configuration', () => {
    test('should only show the selection checkboxes if row selection is enabled', () => {
        const page = document.createElement('test-manage-forms-overview-page');

        page.updateTableOptions();
        assert.equal(page.optionsForms.selectableRows, 'highlight');
        assert.equal(page.optionsForms.rowHeader?.formatter, 'rowSelection');

        page.rowSelection = false;
        page.updateTableOptions();
        assert.isFalse(page.optionsForms.selectableRows);
        assert.isUndefined(page.optionsForms.rowHeader);
    });

    test('should not offer row selection in the manage-submissions overview', () => {
        assert.isTrue(
            document.createElement('dbp-formalize-manage-forms').hasOverviewRowSelection(),
        );
        assert.isFalse(
            document.createElement('dbp-formalize-manage-submissions').hasOverviewRowSelection(),
        );
    });

    test('should add module columns to the forms table', () => {
        const page = document.createElement('test-manage-forms-overview-page');

        page.updateTableOptions();
        assert.deepEqual(
            page.optionsForms.columns
                .filter(({visible}) => visible !== false)
                .map(({field}) => field),
            ['id', 'name', 'numSubmissions', 'actionButton'],
        );
        assert.equal(page.optionsForms.columns.find(({field}) => field === 'name').widthGrow, 4);
        assert.equal(
            page.optionsForms.columns.find(({field}) => field === 'numSubmissions').width,
            120,
        );
        assert.equal(
            page.optionsForms.columns.find(({field}) => field === 'actionButton').width,
            120,
        );

        page.moduleColumns = [
            {field: 'module-organization', title: (lng) => `Organization ${lng}`},
        ];
        page.updateTableOptions();
        assert.deepEqual(
            page.optionsForms.columns
                .filter(({visible}) => visible !== false)
                .map(({field}) => field),
            ['id', 'name', 'module-organization', 'numSubmissions', 'actionButton'],
        );
        assert.equal(page.optionsForms.columns.find(({field}) => field === 'name').widthGrow, 2);
        assert.equal(page.optionsForms.langs.en.columns['module-organization'], 'Organization en');
        assert.equal(page.optionsForms.langs.de.columns['module-organization'], 'Organization de');
    });

    test('should show module columns that are set before the first update', async () => {
        const page = document.createElement('test-manage-forms-overview-page');
        page.moduleColumns = [{field: 'module-organization', title: () => 'Organization'}];
        document.body.appendChild(page);

        try {
            await page.updateComplete;
            assert.include(
                page.optionsForms.columns.map(({field}) => field),
                'module-organization',
            );
        } finally {
            page.remove();
        }
    });

    test('should align submission counts to the left and only actions to the right', () => {
        const page = document.createElement('test-manage-forms-overview-page');
        const defaults = page.optionsForms.columnDefaults;
        for (const column of page.optionsForms.columns.filter(({visible}) => visible !== false)) {
            assert.equal(
                column.hozAlign ?? defaults.hozAlign,
                column.field === 'actionButton' ? 'right' : 'left',
            );
        }
        const countColumn = page.optionsForms.columns.find(({field}) => field === 'numSubmissions');
        assert.notEqual(countColumn.headerHozAlign, 'right');
    });

    test('should wait for translation overrides before building the forms table', () => {
        const page = document.createElement('test-manage-forms-overview-page');
        let buildCount = 0;
        page.getFormsTable = () => ({buildTable: () => buildCount++});

        page._loadingTranslationOverrides = true;
        page.syncTable();
        assert.equal(buildCount, 0);

        page._loadingTranslationOverrides = false;
        page.syncTable();
        assert.equal(buildCount, 1);
    });

    test('should rebuild a forms table that was built with outdated options', () => {
        const page = document.createElement('test-manage-forms-overview-page');
        let destroyCount = 0;
        let buildCount = 0;
        const table = {
            tableReady: false,
            tableBuilding: false,
            tabulatorTable: null,
            buildTable() {
                buildCount++;
                this.tabulatorTable = {destroy: () => destroyCount++};
                this.tableReady = true;
            },
            setData: () => Promise.resolve(),
        };
        page.getFormsTable = () => table;
        page.restoreTableState = () => Promise.resolve();

        page.syncTable();
        assert.equal(buildCount, 1);

        // Unchanged options only update the rows.
        page.syncTable();
        assert.equal(buildCount, 1);
        assert.equal(destroyCount, 0);

        // E.g. new column labels after the translation overrides were loaded.
        page.updateTableOptions();
        page.syncTable();
        assert.equal(destroyCount, 1);
        assert.equal(buildCount, 2);
    });

    test('should use module schema labels when persisted labels are missing', () => {
        const definitions = [
            {field: 'dateCreated', title: 'Date created'},
            {field: 'givenName', title: 'givenName'},
            {field: 'attachments', title: 'attachments'},
            {field: 'submissionId', title: 'submissionId'},
        ];
        const host = {
            availableTags: [],
            form: {
                formId: 'job-offer',
                dataFeedSchema: JSON.stringify({
                    properties: {givenName: {}, attachments: {}},
                    files: {attachments: {}},
                }),
                moduleInstance: {
                    getDataFeedSchema: () => ({
                        properties: {
                            givenName: {
                                localizedName: {de: 'Vorname', en: 'First name'},
                            },
                        },
                        files: {
                            attachments: {
                                localizedName: {de: 'Anhänge', en: 'Attachments'},
                            },
                        },
                    }),
                },
            },
            lang: 'en',
            submissionTables: {
                submitted: {
                    getColumns: () =>
                        definitions.map((definition) => ({
                            getDefinition: () => definition,
                        })),
                },
            },
            submissionsColumnsInitial: {},
        };

        setDefaultSubmissionTableOrder(host, 'submitted');

        const columns = host.submissionsColumnsInitial.submitted;
        assert.equal(columns.find(({field}) => field === 'givenName').title, 'First name');
        assert.equal(columns.find(({field}) => field === 'attachments').title, 'Attachments');
        assert.equal(
            columns.find(({field}) => field === 'form_files-attachments').title,
            'Attachments',
        );
    });

    test('should localize the submission identifier column', () => {
        const host = {
            lang: 'de',
            _i18n: {t: (key) => ({'manage-forms.submission-id': 'Einreichungs-ID'})[key]},
            options_submissions: {},
        };
        setSubmissionFormOptions(host, 'submitted');
        const definitions = [{field: 'submissionId', title: 'submissionId'}];

        host.options_submissions.submitted.autoColumnsDefinitions(definitions);

        assert.equal(definitions[0].title, 'Einreichungs-ID');
    });

    test('should configure the creator as a visible system column', () => {
        const host = {
            lang: 'en',
            _i18n: {t: (key) => ({'manage-forms.creator': 'Creator'})[key]},
            options_submissions: {},
        };
        setSubmissionFormOptions(host, 'submitted');
        const definitions = [{field: 'creatorId', title: 'creatorId'}];

        host.options_submissions.submitted.autoColumnsDefinitions(definitions);

        assert.equal(definitions[0].title, 'Creator');
        assert.isTrue(definitions[0].visible);
    });

    test('should include creatorId only once when it is also present in the schema', () => {
        const definitions = [
            {field: 'dateCreated', title: 'Date created'},
            {field: 'creatorId', title: 'Creator', visible: true},
            {field: 'submissionId', title: 'Submission ID'},
        ];
        const host = {
            availableTags: [],
            form: {
                dataFeedSchema: JSON.stringify({
                    properties: {
                        creatorId: {localizedName: {en: 'Schema creator'}},
                    },
                }),
            },
            lang: 'en',
            submissionTables: {
                submitted: {
                    getColumns: () =>
                        definitions.map((definition) => ({
                            getDefinition: () => definition,
                        })),
                },
            },
            submissionsColumnsInitial: {},
        };

        setDefaultSubmissionTableOrder(host, 'submitted');

        assert.lengthOf(
            host.submissionsColumnsInitial.submitted.filter(({field}) => field === 'creatorId'),
            1,
        );
        assert.equal(
            host.submissionsColumnsInitial.submitted.find(({field}) => field === 'creatorId').title,
            'Creator',
        );
    });
});

/**
 * Creates an overview page with the given forms selected in a stubbed table.
 */
function createOverviewPage({
    actionHost,
    actionDefinitions = createDefaultManageFormsOverviewActions(),
    formsById = new Map(),
    selectedForms = [],
    forms = [],
}) {
    const page = document.createElement('test-manage-forms-overview-page');
    page.getFormsTable = () => ({
        tabulatorTable: {getSelectedData: () => selectedForms},
    });
    page.actionHost = actionHost;
    page.actionDefinitions = actionDefinitions;
    page.formsById = formsById;
    page.forms = forms;
    page.updateActions();
    return page;
}

suite('dbp-formalize-manage-forms basics', () => {
    let node;

    setup(async () => {
        node = document.createElement('dbp-formalize-manage-forms');
        node.auth = {token: ''};
        node.refreshTableReferences = () => {};
        document.body.appendChild(node);
        await node.updateComplete;
    });

    teardown(() => {
        node.remove();
    });

    test('should render', () => {
        assert(!!node.shadowRoot);
    });

    test('should expose editing a form in the routing URL', () => {
        const calls = [];
        const dialog = {
            existingForm: null,
            open: () => calls.push(['open']),
        };
        const moduleInstance = {getEditFormComponent: () => document.createElement('div')};
        node.forms.set('job-offer', {
            formId: 'job-offer',
            formSlug: 'job-offer',
            formName: 'Job offer',
            moduleInstance,
            additionalData: {title: 'Job offer'},
            localizedNames: [],
        });
        node._ = () => dialog;
        node.sendSetPropertyEvent = (...args) => calls.push(args);

        node.handleOpenEditFormDialog('job-offer');

        assert.deepInclude(calls, ['routing-url', '/job-offer/edit', true]);
        assert.deepInclude(calls, ['open']);
        assert.equal(dialog.existingForm.formId, 'job-offer');
    });

    test('should preserve form-list parameters when returning to the overview', () => {
        const host = document.createElement('test-manage-submissions');
        const calls = [];
        host.getRoutingData = () => ({
            pathname: '/job-offer',
            pathSegments: ['job-offer'],
            queryParams: new URLSearchParams(
                'forms-search=cont&forms-page=2&draft-search=application',
            ),
        });
        host.sendSetPropertyEvent = (...args) => calls.push(args);

        host.handleBackToOverview();

        assert.deepEqual(calls, [['routing-url', '/?forms-search=cont&forms-page=2', true]]);
        assert.equal(host.activeFormId, '');
        assert.isTrue(host.showFormsTable);
    });

    test('should open an edit URL instead of the submissions page', () => {
        const calls = [];
        node.forms.set('job-offer', {formId: 'job-offer'});
        node.allForms = [{formId: 'job-offer'}];
        node.getRoutingData = () => ({pathSegments: ['job-offer', 'edit']});
        node._ = () => ({existingForm: null});
        node.handleOpenEditFormDialog = (formId, updateRoutingUrl) =>
            calls.push(`edit:${formId}:${updateRoutingUrl}`);

        node.handleRoute();

        assert.isTrue(node.showFormsTable);
        assert.deepEqual(calls, ['edit:job-offer:false']);
    });

    test('should open the submissions of a routed form', () => {
        const host = document.createElement('test-manage-submissions');
        host.forms.set('job-offer', {formId: 'job-offer'});
        host.allForms = [{formId: 'job-offer'}];
        host.getRoutingData = () => ({pathSegments: ['job-offer']});

        document.body.appendChild(host);
        host.handleRoute();
        host.remove();

        assert.equal(host.activeFormId, 'job-offer');
        assert.isFalse(host.showFormsTable);
    });

    test('should resolve enabled overview actions for one manageable form', () => {
        const form = {
            formId: 'job-offer',
            grantedActions: ['manage'],
        };
        const page = createOverviewPage({
            actionHost: {enableFormsBulkDelete: true, _i18n: {t: (key) => key}},
            formsById: new Map([
                [
                    'job-offer',
                    {
                        formId: 'job-offer',
                        moduleInstance: {
                            getEditFormComponent: () => document.createElement('div'),
                        },
                    },
                ],
            ]),
            selectedForms: [form],
        });

        assert.equal(page.selectedFormsCount, 1);
        // Single-item actions like edit and edit permissions are only offered in the row actions menu
        assert.deepEqual(
            page.actions.map(({value, disabled}) => ({value, disabled})),
            [{value: 'delete', disabled: false}],
        );
    });

    test('should disable form actions without the required grants', () => {
        const form = {formId: 'job-offer', grantedActions: ['read']};
        const page = createOverviewPage({
            actionHost: {enableFormsBulkDelete: true, _i18n: {t: (key) => key}},
            formsById: new Map([['job-offer', {moduleInstance: {getEditFormComponent: () => {}}}]]),
            selectedForms: [form],
        });

        assert.isTrue(page.actions.every((action) => action.disabled));
    });

    test('should offer deleting all deletable forms when nothing is selected', () => {
        const forms = [
            {formId: 'job-offer-1', grantedActions: ['delete']},
            {formId: 'job-offer-2', grantedActions: ['read']},
            {formId: 'job-offer-3', grantedActions: ['manage']},
        ];
        let deletedFormIds = null;
        const page = createOverviewPage({
            actionHost: {
                enableFormsBulkDelete: true,
                _i18n: {t: (key, options) => `${key}:${options?.n ?? ''}`},
                handleDeleteForms: (formIds) => (deletedFormIds = formIds),
            },
            formsById: new Map(forms.map((form) => [form.formId, form])),
            forms,
        });

        assert.deepEqual(
            page.actions.map(({value, label, disabled}) => ({value, label, disabled})),
            [
                {
                    value: 'delete-all',
                    label: 'manage-forms.delete-all-forms-button-text:2',
                    disabled: false,
                },
            ],
        );

        page.runAction('delete-all');
        assert.deepEqual(deletedFormIds, ['job-offer-1', 'job-offer-3']);
    });

    test('should not offer deleting all forms when bulk deletion is disabled', () => {
        const forms = [{formId: 'job-offer', grantedActions: ['manage']}];
        const page = createOverviewPage({
            actionHost: {enableFormsBulkDelete: false, _i18n: {t: (key) => key}},
            formsById: new Map(forms.map((form) => [form.formId, form])),
            forms,
        });

        assert.deepEqual(page.actions, []);
    });

    test('should execute a resolved overview action without action-specific dispatch code', () => {
        const form = {formId: 'job-offer'};
        let handledContext = null;
        const page = createOverviewPage({
            actionHost: {_i18n: {t: (key) => key}},
            actionDefinitions: [
                {
                    id: 'custom-action',
                    placements: ['dropdown'],
                    label: 'Custom action',
                    handler: (context) => (handledContext = context),
                },
            ],
            formsById: new Map([['job-offer', form]]),
            selectedForms: [form],
        });

        page.runAction('custom-action');

        assert.equal(handledContext.form.formId, form.formId);
        assert.deepEqual(
            handledContext.items.map((item) => item.formId),
            [form.formId],
        );
    });

    test('should not offer permission editing for multiple forms', () => {
        const forms = [
            {formId: 'job-offer-1', grantedActions: ['manage']},
            {formId: 'job-offer-2', grantedActions: ['manage']},
        ];
        const page = createOverviewPage({
            actionHost: {enableFormsBulkDelete: true, _i18n: {t: (key) => key}},
            formsById: new Map(forms.map((form) => [form.formId, form])),
            selectedForms: forms,
        });

        assert.deepEqual(
            page.actions.map((action) => action.value),
            ['delete'],
        );
    });

    test('should edit the permissions of a single form from its row', () => {
        let editedFormIds = null;
        const host = {
            _i18n: {t: (key) => key},
            handleEditFormPermission: (formIds) => (editedFormIds = formIds),
        };
        const action = createDefaultManageFormsOverviewActions().find(
            ({id}) => id === 'edit-permission',
        );
        const form = {formId: 'job-offer', grantedActions: ['manage']};
        const context = createManageFormsOverviewActionContext(host, [form]);

        assert.deepEqual(action.placements, [OVERVIEW_ACTION_PLACEMENTS.ROW]);
        assert.isTrue(resolveManageFormsOverviewAction(action, context).enabled);
        action.handler(context);
        assert.deepEqual(editedFormIds, ['job-offer']);

        const readOnlyContext = createManageFormsOverviewActionContext(host, [
            {formId: 'job-offer', grantedActions: ['read']},
        ]);
        assert.isFalse(resolveManageFormsOverviewAction(action, readOnlyContext).enabled);
    });

    test('should disable deletion when form bulk deletion is not enabled', () => {
        const form = {formId: 'job-offer', grantedActions: ['manage']};
        const page = createOverviewPage({
            actionHost: {enableFormsBulkDelete: false, _i18n: {t: (key) => key}},
            formsById: new Map([['job-offer', {moduleInstance: {getEditFormComponent: () => {}}}]]),
            selectedForms: [form],
        });

        assert.notInclude(
            page.actions.map((action) => action.value),
            'delete',
        );
    });

    test('should open the permission dialog for a form resource', () => {
        const calls = [];
        const dialog = {
            resourceIdentifier: '',
            open: () => calls.push('open'),
        };
        const actionHost = {
            _: (selector) =>
                selector === '#form-grant-permission-dialog'
                    ? dialog
                    : document.createElement('div'),
        };

        node.openPermissionDialog.call(actionHost, ['job-offer-1', 'job-offer-2']);

        assert.equal(dialog.resourceClassIdentifier, 'DbpRelayFormalizeForm');
        assert.equal(dialog.resourceIdentifier, '');
        assert.deepEqual(dialog.resourceIdentifiers, ['job-offer-1', 'job-offer-2']);
        assert.deepEqual(calls, ['open']);
        assert.equal(
            node.shadowRoot
                .querySelector('#form-grant-permission-dialog')
                .getAttribute('resource-class-identifier'),
            'DbpRelayFormalizeForm',
        );
    });

    test('should offer collection permission editing only when enabled and independently of form grants', () => {
        const form = {
            formId: 'job-offer',
            grantedActions: ['update'],
            grantedSubmissionCollectionActions: ['manage'],
        };
        const actionId = 'edit-submission-collection-permission';
        node.enableSubmissionPermissionEditing = true;
        assert.isFalse(node.createDefaultOverviewActions().some(({id}) => id === actionId));
        assert.isFalse(
            createDefaultManageSubmissionsOverviewActions().some(({id}) => id === actionId),
        );

        node.enableSubmissionCollectionPermissionEditing = true;
        const actions = node.createDefaultOverviewActions();
        const action = actions.find(({id}) => id === actionId);
        const formPermissionAction = actions.find(({id}) => id === 'edit-permission');
        const resolve = (action, items = [form]) =>
            resolveManageFormsOverviewAction(
                action,
                createManageFormsOverviewActionContext(node, items),
            );

        assert.deepEqual(action.placements, [OVERVIEW_ACTION_PLACEMENTS.ROW]);
        assert.isTrue(resolve(action).visible);
        assert.isTrue(resolve(action).enabled);
        assert.isFalse(resolve(formPermissionAction).enabled);
        assert.isFalse(resolve(action, [form, form]).enabled);
        assert.isFalse(
            resolve(action, [
                {
                    ...form,
                    grantedActions: ['manage'],
                    grantedSubmissionCollectionActions: ['read'],
                },
            ]).enabled,
        );
    });

    test('should open collection permissions without submissions and reset the dialog for form permissions', async () => {
        const form = {
            formId: 'job-offer',
            formName: 'Default name',
            localizedNames: [{languageTag: node.lang, name: 'Localized offer'}],
            grantedSubmissionCollectionActions: ['manage'],
        };
        node.forms.set(form.formId, form);
        const dialog = node.shadowRoot.querySelector('#form-grant-permission-dialog');
        let opened = 0;
        dialog.open = () => opened++;
        node._i18n.addResourceBundle(
            node.lang,
            'translation',
            {
                'manage-forms': {
                    'edit-submission-collection-permission-modal-title':
                        'Edit application permissions',
                    'edit-submission-collection-permission-modal-description':
                        'Edit applications for {{- formName}}',
                },
            },
            true,
            true,
        );

        node.handleEditSubmissionCollectionPermission(form);
        assert.equal(opened, 0);
        node.enableSubmissionCollectionPermissionEditing = true;
        node.handleEditSubmissionCollectionPermission({
            ...form,
            grantedSubmissionCollectionActions: ['read'],
        });
        assert.equal(opened, 0);
        node.handleEditSubmissionCollectionPermission(form);
        await node.updateComplete;

        assert.equal(opened, 1);
        assert.equal(dialog.resourceClassIdentifier, 'DbpRelayFormalizeSubmissionCollection');
        assert.deepEqual(dialog.resourceIdentifiers, [form.formId]);
        assert.equal(dialog.modalTitle, 'Edit application permissions');
        assert.equal(dialog.modalDescription, 'Edit applications for Localized offer');

        node.handleEditFormPermission([form.formId]);
        await node.updateComplete;
        assert.equal(opened, 2);
        assert.equal(dialog.resourceClassIdentifier, 'DbpRelayFormalizeForm');
        assert.equal(dialog.modalTitle, node._i18n.t('manage-forms.edit-permission-modal-title'));
        assert.isEmpty(dialog.modalDescription);
    });

    test('emphasizes only the localized job title in both permission descriptions', async () => {
        const formName = 'Research <Lead> & coordinator';
        const form = {
            formId: 'job-offer',
            formName: 'Default name',
            localizedNames: [{languageTag: node.lang, name: formName}],
            grantedSubmissionCollectionActions: ['manage'],
        };
        node.forms.set(form.formId, form);
        node.enableSubmissionCollectionPermissionEditing = true;
        const dialog = node.shadowRoot.querySelector('#form-grant-permission-dialog');
        dialog.open = () => {};
        node._i18n.addResourceBundle(
            node.lang,
            'translation',
            {
                'manage-forms': {
                    'edit-form-permission-modal-description':
                        'Edit the job offer “{{- emphasizedFormName}}”.',
                    'edit-submission-collection-permission-modal-description':
                        'For {{- emphasizedFormName}}, edit all current and future applications.',
                },
            },
            true,
            true,
        );

        const assertDescription = async (expected) => {
            await node.updateComplete;
            await dialog.updateComplete;
            const description = dialog.shadowRoot.querySelector('.modal-description');
            assert.equal(description.textContent, expected);
            assert.equal(description.children.length, 1);
            const emphasis = description.querySelector('em');
            assert.equal(emphasis.textContent, formName);
            assert.equal(emphasis.children.length, 0);
        };

        node.handleEditFormPermission([form.formId]);
        await assertDescription(`Edit the job offer “${formName}”.`);
        node.handleEditSubmissionCollectionPermission(form);
        await assertDescription(`For ${formName}, edit all current and future applications.`);
    });

    test('should not open permission editing without a submission', () => {
        const calls = [];
        const dialog = {
            resourceIdentifier: '',
            resourceIdentifiers: [],
            open: () => calls.push('open'),
        };
        const actionHost = {enableSubmissionPermissionEditing: true, _: () => dialog};

        FormSubmissions.prototype.handleEditSubmissionsPermission.call(actionHost, 'submitted');

        assert.deepEqual(calls, []);
    });

    test('should open permission editing for a single submission of a row', () => {
        const dialog = {resourceIdentifier: '', resourceIdentifiers: [], open: () => {}};
        const actionHost = {enableSubmissionPermissionEditing: true, _: () => dialog};

        FormSubmissions.prototype.handleEditSubmissionsPermission.call(actionHost, 'submitted', [
            'submission-1',
        ]);

        assert.equal(dialog.resourceIdentifier, 'submission-1');
        assert.deepEqual(dialog.resourceIdentifiers, ['submission-1']);
    });
});

suite('manage forms action menus', () => {
    test('should show the row actions menu as popover and run the selected action', async () => {
        let selectedEvent = null;
        const host = {
            createScopedElement: (tagName) => document.createElement(tagName),
        };
        const menu = createRowActionsMenu(host, 'Actions for Example', [
            {value: 'edit', label: 'Edit', iconName: 'pencil', handler: () => {}},
            {
                value: 'delete',
                label: 'Delete',
                iconName: 'trash',
                handler: (event) => (selectedEvent = event),
            },
        ]);
        let rowClicked = false;
        const row = document.createElement('div');
        row.addEventListener('click', () => (rowClicked = true));
        row.appendChild(menu);
        document.body.appendChild(row);

        try {
            await menu.updateComplete;
            const trigger = menu.shadowRoot.querySelector('.trigger');
            assert.equal(trigger.getAttribute('aria-label'), 'Actions for Example');
            assert.equal(trigger.getAttribute('aria-expanded'), 'false');

            trigger.click();
            await menu.updateComplete;
            const popover = menu.shadowRoot.querySelector('.menu');
            assert.isTrue(popover.matches(':popover-open'));
            // The menu is placed below the trigger and aligned to its right edge
            const triggerRect = trigger.getBoundingClientRect();
            const popoverRect = popover.getBoundingClientRect();
            assert.approximately(popoverRect.top, triggerRect.bottom + 4, 1);
            assert.isAtMost(
                popoverRect.right,
                Math.max(triggerRect.right, popoverRect.width + 8) + 1,
            );
            assert.equal(trigger.getAttribute('aria-expanded'), 'true');
            assert.isFalse(rowClicked);

            const items = [...menu.shadowRoot.querySelectorAll('[role="menuitem"]')];
            assert.deepEqual(
                items.map((item) => item.textContent.trim()),
                ['Edit', 'Delete'],
            );

            items[1].click();
            await menu.updateComplete;
            assert.isNotNull(selectedEvent);
            assert.isFalse(menu.open);
            assert.isNull(menu.shadowRoot.querySelector('.menu'));
            assert.isFalse(rowClicked);
        } finally {
            row.remove();
        }
    });

    test('should render supplied dropdown actions', async () => {
        const element = document.createElement('test-manage-forms-overview-page');
        element.selectedFormsCount = 1;
        element.actions = [{value: 'edit', label: 'Edit', iconName: 'pencil', disabled: false}];
        document.body.appendChild(element);
        await element.updateComplete;

        const select = element.shadowRoot.querySelector('#forms-table-actions-select');
        assert.include(
            select.options.map((option) => option.value),
            'edit',
        );

        element.actions = [];
        await element.updateComplete;
        assert.notInclude(
            select.options.map((option) => option.value),
            'edit',
        );
        element.remove();
    });

    test('should let a module customize row actions without changing defaults', async () => {
        const originalFetch = window.fetch;
        const createModule = (frontendKey, iconName) => ({
            getFormFrontendKey: () => frontendKey,
            getUrlSlug: () => frontendKey,
            getManageFormsOverviewActions: (_context, actions) =>
                iconName ? actions.map((action) => ({...action, iconName})) : actions,
        });
        const host = {
            _i18n: {t: (key) => key},
            entryPointUrl: 'https://example.com',
            auth: {token: 'token'},
            allForms: [],
            allowListFrontendKeys: [],
            denyListFrontendKeys: [],
            loadedModules: new Map([
                ['custom', {formId: 'custom', moduleInstance: createModule('custom', 'eye')}],
                ['default', {formId: 'default', moduleInstance: createModule('default', null)}],
            ]),
            forms: new Map(),
            formsGrantedActions: new Map(),
            lang: 'en',
            createDefaultOverviewActions: createDefaultManageSubmissionsOverviewActions,
            createScopedElement: () => {
                const button = document.createElement('button');
                button.iconName = 'keyword-research';
                return button;
            },
            sendSetPropertyEvent: () => {},
        };
        window.fetch = () =>
            Promise.resolve({
                ok: true,
                json: () =>
                    Promise.resolve({
                        'hydra:member': ['custom', 'default'].map((frontendKey) => ({
                            identifier: frontendKey,
                            frontendKey,
                            name: frontendKey,
                            localizedNames: [],
                            grantedActions: ['read'],
                            grantedFormActions: ['update'],
                            grantedSubmissionCollectionActions: [],
                        })),
                    }),
            });

        try {
            await getListOfAllForms(host);
        } finally {
            window.fetch = originalFetch;
        }

        const getIconName = (formId) =>
            getInlineRowActionButtons(
                host.allForms.find((form) => form.formId === formId).actionButton,
            ).find((button) => button.dataset.action === 'open-submissions').iconName;
        assert.equal(getIconName('custom'), 'eye');
        assert.equal(getIconName('default'), 'list');
        const defaultActions = [{id: 'default'}];
        assert.equal(
            new BaseObject().getManageFormsOverviewActions({}, defaultActions),
            defaultActions,
        );
    });

    test('should append module actions beside the default row action', async () => {
        const originalFetch = window.fetch;
        let actionContext = null;
        let grantedActions = ['read'];
        const moduleInstance = {
            getFormFrontendKey: () => 'job-offer',
            getUrlSlug: () => 'job-offer',
            getEditFormComponent: () => document.createElement('div'),
            getManageFormsOverviewActions: (_context, actions) => [
                ...actions.map((action) =>
                    action.id === 'edit' ? {...action, placements: ['row']} : action,
                ),
                {
                    id: 'preview',
                    iconName: 'eye',
                    placements: ['row'],
                    title: 'Preview',
                    ariaLabel: 'Preview job offer',
                    handler: (context) => (actionContext = context),
                },
            ],
        };
        const host = {
            _i18n: {t: (key) => key},
            entryPointUrl: 'https://example.com',
            auth: {token: 'token'},
            allForms: [],
            allowListFrontendKeys: [],
            denyListFrontendKeys: [],
            loadedModules: new Map([['job-offer', {formId: 'job-offer', moduleInstance}]]),
            forms: new Map(),
            formsGrantedActions: new Map(),
            lang: 'en',
            createDefaultOverviewActions: () => [...createDefaultManageFormsOverviewActions()],
            createScopedElement: () => document.createElement('button'),
            sendSetPropertyEvent: () => {},
        };
        window.fetch = () =>
            Promise.resolve({
                ok: true,
                json: () =>
                    Promise.resolve({
                        'hydra:member': [
                            {
                                identifier: 'job-1',
                                frontendKey: 'job-offer',
                                name: 'Developer',
                                localizedNames: [],
                                additionalData: {title: 'Developer'},
                                grantedActions,
                                grantedFormActions: ['update'],
                                grantedSubmissionCollectionActions: [],
                            },
                        ],
                    }),
            });

        try {
            await getListOfAllForms(host);

            const actionButton = host.allForms[0].actionButton;
            // Opening the submissions is always visible, all other actions are in the menu
            assert.deepEqual(getInlineRowActionIds(actionButton), ['open-submissions']);
            assert.deepEqual(getRowActionIds(actionButton), ['preview']);
            assert.equal(getRowActions(actionButton)[0].iconName, 'eye');
            assert.equal(getRowActions(actionButton)[0].label, 'Preview');

            host.forms.set('job-1', {...host.forms.get('job-1'), formName: 'Updated developer'});
            runRowAction(actionButton, 'preview');
            assert.equal(actionContext.host, host);
            assert.equal(actionContext.form.formId, 'job-1');
            assert.equal(actionContext.form.formName, 'Updated developer');
            assert.deepEqual(actionContext.form.grantedActions, ['read']);

            grantedActions = ['manage'];
            await getListOfAllForms(host);
            assert.deepEqual(host.allForms[0].grantedActions, ['manage']);
            assert.deepEqual(
                host.formsOverviewActionDefinitions.map((action) => action.id),
                [
                    'open-submissions',
                    'website-links',
                    'edit',
                    'edit-permission',
                    'delete',
                    'delete-all',
                    'preview',
                ],
            );
            // The row menu contains every other action that is possible for this single form
            assert.deepEqual(getInlineRowActionIds(host.allForms[0].actionButton), [
                'open-submissions',
            ]);
            assert.deepEqual(getRowActionIds(host.allForms[0].actionButton), [
                'edit',
                'edit-permission',
                'preview',
            ]);
        } finally {
            window.fetch = originalFetch;
        }
    });

    test('should forward submission authorization settings when saving forms', async () => {
        const originalFetch = window.fetch;
        const requests = [];
        window.fetch = (url, options) => {
            requests.push({url, options});
            return Promise.resolve({ok: true, json: () => Promise.resolve({identifier: 'form-1'})});
        };
        const host = {
            auth: {token: 'token'},
            entryPointUrl: 'https://example.com',
            _i18n: {t: (key) => key},
        };
        const formData = {
            name: 'Job offer',
            localizedNames: [],
            frontendKey: 'job-offer',
            grantBasedSubmissionAuthorization: true,
            allowedActionsWhenSubmitted: ['read'],
        };

        try {
            await apiCreateForm(host, formData);
            await apiUpdateForm(host, 'form-1', formData);
        } finally {
            window.fetch = originalFetch;
        }

        assert.lengthOf(requests, 2);
        requests.forEach(({options}) => {
            const body = JSON.parse(options.body);
            assert.isTrue(body.grantBasedSubmissionAuthorization);
            assert.deepEqual(body.allowedActionsWhenSubmitted, ['read']);
        });
    });

    test('should only show forms with grants relevant to form management', async () => {
        const originalFetch = window.fetch;
        const moduleInstance = {
            getFormFrontendKey: () => 'job-offer',
            getUrlSlug: () => 'job-offer',
            getEditFormComponent: () => document.createElement('div'),
        };
        const makeHost = (
            grantedActions,
            grantedFormActions,
            grantedSubmissionCollectionActions,
        ) => ({
            _i18n: {t: (key) => key},
            entryPointUrl: 'https://example.com',
            auth: {token: 'token'},
            allForms: [],
            allowListFrontendKeys: [],
            denyListFrontendKeys: [],
            loadedModules: new Map([['job-offer', {formId: 'job-offer', moduleInstance}]]),
            forms: new Map(),
            formsGrantedActions: new Map(),
            lang: 'en',
            createScopedElement: () => document.createElement('button'),
            sendSetPropertyEvent: () => {},
            apiGrantedActions: grantedActions,
            apiGrantedFormActions: grantedFormActions,
            apiGrantedSubmissionCollectionActions: grantedSubmissionCollectionActions,
        });
        window.fetch = () =>
            Promise.resolve({
                ok: true,
                json: () =>
                    Promise.resolve({
                        'hydra:member': [
                            {
                                identifier: 'job-offer',
                                frontendKey: 'job-offer',
                                name: 'Job offer',
                                localizedNames: [],
                                grantedActions: currentHost.apiGrantedActions,
                                grantedFormActions: currentHost.apiGrantedFormActions,
                                grantedSubmissionCollectionActions:
                                    currentHost.apiGrantedSubmissionCollectionActions,
                            },
                        ],
                    }),
            });
        let currentHost;

        try {
            currentHost = makeHost(['read'], ['read'], []);
            await getListOfAllForms(currentHost);
            assert.isEmpty(currentHost.allForms);

            currentHost = makeHost(
                ['read', 'create_submissions'],
                ['read'],
                ['create_submissions'],
            );
            await getListOfAllForms(currentHost);
            assert.isEmpty(currentHost.allForms);

            for (const action of ['update', 'delete', 'manage']) {
                currentHost = makeHost(['read'], [action], []);
                await getListOfAllForms(currentHost);
                assert.lengthOf(currentHost.allForms, 1);
            }

            for (const action of ['read', 'manage']) {
                currentHost = makeHost(['read'], [], [action]);
                await getListOfAllForms(currentHost);
                assert.lengthOf(currentHost.allForms, 1);
            }
        } finally {
            window.fetch = originalFetch;
        }
    });

    test('should only list forms with an edit right in the manage-forms activity', () => {
        assert.isFalse(hasFormEditRight({grantedFormActions: ['read']}));
        assert.isFalse(hasFormEditRight({grantedFormActions: ['read', 'delete']}));
        assert.isFalse(
            hasFormEditRight({
                grantedFormActions: [],
                grantedSubmissionCollectionActions: ['read'],
            }),
        );
        assert.isTrue(hasFormEditRight({grantedFormActions: ['read', 'update']}));
        assert.isTrue(hasFormEditRight({grantedFormActions: ['manage']}));

        const host = document.createElement('test-manage-forms');
        assert.isTrue(host.isFormListed({grantedFormActions: ['update']}));
        assert.isFalse(host.isFormListed({grantedFormActions: ['read', 'create_submissions']}));
        assert.deepEqual(
            host.createDefaultOverviewActions().map(({id}) => id),
            [
                'open-submissions',
                'website-links',
                'edit',
                'edit-permission',
                'delete',
                'delete-all',
            ],
        );
    });

    test('should request forms with readable submissions in the manage-submissions activity', async () => {
        const originalFetch = window.fetch;
        const requestedUrls = [];
        const host = document.createElement('test-manage-submissions');
        host.entryPointUrl = 'https://example.com';
        host.auth = {token: 'token', 'user-id': 'user-1'};
        host.createScopedElement = () => document.createElement('button');
        window.fetch = (url) => {
            requestedUrls.push(url);
            if (!url.includes('/formalize/forms?')) {
                return Promise.resolve({ok: false, status: 404});
            }
            return Promise.resolve({
                ok: true,
                json: () =>
                    Promise.resolve({
                        'hydra:member': [
                            {
                                identifier: 'own-submissions',
                                name: 'Own submissions',
                                localizedNames: [],
                                grantedActions: ['read', 'create_submissions'],
                                grantedFormActions: ['read', 'create_submissions'],
                                grantedSubmissionCollectionActions: [],
                            },
                        ],
                    }),
            });
        };

        try {
            await getListOfAllForms(host);
        } finally {
            window.fetch = originalFetch;
        }

        const url = new URL(requestedUrls[0]);
        assert.equal(url.pathname, '/formalize/forms');
        assert.equal(url.searchParams.get('whereMayReadSubmissions'), 'true');
        assert.equal(url.searchParams.get('perPage'), '9999');
        // Trust the backend's form eligibility without additional requests.
        assert.lengthOf(requestedUrls, 1);
        assert.lengthOf(host.allForms, 1);
        assert.deepEqual(getInlineRowActionIds(host.allForms[0].actionButton), [
            'open-submissions',
        ]);
    });

    test('should add module column values to the rows and refresh changed values', async () => {
        const originalFetch = window.fetch;
        let companyName = 'Example Company';
        class OrganizationModule extends BaseObject {
            getFormFrontendKey() {
                return 'organization-form';
            }

            getManageFormsOverviewColumns({host}) {
                return [
                    {
                        field: 'organization',
                        title: () => 'Organization',
                        getValue: (form) =>
                            form.additionalData?.companyName || host.universityShortName,
                    },
                    // Invalid columns are ignored
                    {field: 'invalid'},
                ];
            }
        }
        const makeEntry = (identifier, frontendKey, additionalData) => ({
            identifier,
            frontendKey,
            name: identifier,
            localizedNames: [],
            grantedActions: ['read'],
            grantedFormActions: ['update'],
            grantedSubmissionCollectionActions: [],
            additionalData,
        });
        const host = {
            _i18n: {t: (key) => key},
            entryPointUrl: 'https://example.com',
            auth: {token: 'token'},
            allForms: [],
            allowListFrontendKeys: [],
            denyListFrontendKeys: [],
            loadedModules: new Map([
                [
                    'organization-form',
                    {formId: 'module-form', moduleInstance: new OrganizationModule()},
                ],
            ]),
            forms: new Map(),
            formsGrantedActions: new Map(),
            formsOverviewColumns: [],
            lang: 'en',
            universityShortName: 'Example University',
            createScopedElement: () => document.createElement('button'),
            sendSetPropertyEvent: () => {},
        };

        window.fetch = () =>
            Promise.resolve({
                ok: true,
                json: () =>
                    Promise.resolve({
                        'hydra:member': [
                            makeEntry('external', 'organization-form', {companyName}),
                            makeEntry('internal', 'organization-form', {}),
                            makeEntry('other', 'other-form', {companyName: 'Ignored Company'}),
                        ],
                    }),
            });

        try {
            await getListOfAllForms(host);
            assert.deepEqual(
                host.formsOverviewColumns.map(({field}) => field),
                ['module-organization'],
            );
            assert.equal(host.formsOverviewColumns[0].title('en'), 'Organization');
            assert.deepEqual(
                host.allForms.map((form) => form['module-organization']),
                ['Example Company', 'Example University', ''],
            );

            companyName = 'Updated Company';
            await getListOfAllForms(host);
            assert.equal(host.allForms[0]['module-organization'], 'Updated Company');
        } finally {
            window.fetch = originalFetch;
        }
    });

    test('should disable the dropdown when all supplied actions are disabled', async () => {
        const page = document.createElement('test-manage-forms-overview-page');
        page.selectedFormsCount = 1;
        page.actions = ['delete', 'edit', 'edit-permission'].map((value) => ({
            value,
            label: value,
            disabled: true,
        }));
        document.body.appendChild(page);
        await page.updateComplete;

        const select = page.shadowRoot.querySelector('dbp-select');
        const actions = select.options.map(({value}) => value);
        assert.deepEqual(actions, ['delete', 'edit', 'edit-permission']);
        assert.isTrue(select.hasAttribute('disabled'));

        page.actions = page.actions.map((action) =>
            action.value === 'edit-permission' ? {...action, disabled: false} : action,
        );
        await page.updateComplete;
        assert.isFalse(select.hasAttribute('disabled'));

        page.remove();
    });

    test('should render only supplied dropdown actions', async () => {
        const page = document.createElement('test-manage-forms-overview-page');
        page.selectedFormsCount = 1;
        page.actions = [
            {value: 'edit', label: 'Edit', disabled: false},
            {value: 'edit-permission', label: 'Edit permissions', disabled: false},
        ];
        document.body.appendChild(page);
        await page.updateComplete;

        const select = page.shadowRoot.querySelector('dbp-select');
        assert.deepEqual(
            select.options.map(({value}) => value),
            ['edit', 'edit-permission'],
        );
        assert.isFalse(select.hasAttribute('disabled'));

        page.remove();
    });

    test('should search visible form table fields and reset the search', async () => {
        const page = document.createElement('test-manage-forms-overview-page');
        page.optionsForms = {
            columns: [
                {field: 'id'},
                {field: 'name'},
                {field: 'formId', visible: false},
                {field: 'actionButton', formatter: 'html'},
            ],
        };
        const filters = [];
        const searchValues = [];
        let clearCount = 0;
        page.getFormsTable = () => ({
            setFilter: (filter) => filters.push(filter),
            clearFilter: () => clearCount++,
        });
        document.body.appendChild(page);
        page.addEventListener('forms-search-change', (event) => {
            searchValues.push(event.detail.value);
        });
        await page.updateComplete;

        const searchInput = page.getSearchbar();
        searchInput.value = 'Job offer';
        searchInput.dispatchEvent(new Event('input'));
        await page.updateComplete;

        assert.deepEqual(filters, [
            [
                [
                    {field: 'id', type: 'like', value: 'Job offer'},
                    {field: 'name', type: 'like', value: 'Job offer'},
                ],
            ],
        ]);

        page.shadowRoot.querySelector('.reset-search').click();
        assert.equal(searchInput.value, '');
        assert.equal(clearCount, 1);
        assert.deepEqual(searchValues, ['Job offer', '']);

        page.remove();
    });

    test('should search submissions as the user types', async () => {
        const page = document.createElement('test-manage-form-submissions-page');
        page.noSubmissionAvailable = {draft: false, submitted: true};
        page.submissions = {draft: [{name: 'Draft'}], submitted: []};
        page.isActionAvailable = {draft: false, submitted: false};
        const searchedStates = [];
        page.addEventListener('submission-search', (event) => {
            searchedStates.push(event.detail.state);
        });
        document.body.appendChild(page);
        await page.updateComplete;

        const searchInput = page.getSearchbar('draft');
        searchInput.value = 'Draft';
        searchInput.dispatchEvent(new Event('input'));

        assert.deepEqual(searchedStates, ['draft']);
        page.remove();
    });

    test('should label the search columns with their localized titles', async () => {
        const page = document.createElement('test-manage-form-submissions-page');
        page.lang = 'de';
        page.noSubmissionAvailable = {draft: false, submitted: true};
        page.isActionAvailable = {draft: false, submitted: false};
        page.submissionColumnOptions = {
            draft: [
                {field: 'givenName', title: 'Vorname'},
                {field: 'form_files-attachments', title: 'Anhänge'},
            ],
            submitted: [],
        };
        document.body.appendChild(page);
        await page.updateComplete;

        const searchColumn = page.getSearchSelect('draft');
        // The option values stay the raw field names because filterTable() and the
        // search column query parameter rely on them.
        assert.deepEqual(
            Array.from(searchColumn.options).map((option) => [
                option.value,
                option.textContent.trim(),
            ]),
            [
                ['all', 'Alle Spalten'],
                ['givenName', 'Vorname'],
                ['form_files-attachments', 'Anhänge'],
            ],
        );

        page.lang = 'en';
        await page.updateComplete;
        assert.equal(searchColumn.options[0].textContent.trim(), 'All columns');

        page.remove();
    });

    test('should build the search column options from the table columns', () => {
        const host = document.createElement('test-form-submissions');
        host.submissionTables.draft = {
            getColumnDefinitions: () => [
                // The row selection header has no field.
                {formatter: 'rowSelection'},
                {field: 'rowIndex', title: 'ID'},
                {field: 'givenName', title: 'Vorname'},
                // Without a title the raw field name is used.
                {field: 'notes'},
                {field: 'htmlButtons', title: ''},
            ],
        };

        host.updateSubmissionColumnOptions('draft');

        assert.deepEqual(host.submissionColumnOptions.draft, [
            {field: 'givenName', title: 'Vorname'},
            {field: 'notes', title: 'notes'},
        ]);
    });

    test('should fall back to the initial columns while the table has none', () => {
        const host = document.createElement('test-form-submissions');
        host.submissionsColumnsInitial.draft = [
            {field: 'rowIndex', title: 'ID'},
            {field: 'givenName', title: 'Vorname'},
        ];
        host.submissionTables.draft = null;

        host.updateSubmissionColumnOptions('draft');

        assert.deepEqual(host.submissionColumnOptions.draft, [
            {field: 'givenName', title: 'Vorname'},
        ]);
    });

    test('should read the search column labels after the schema columns are applied', () => {
        const host = document.createElement('test-form-submissions');
        // Tabulator generates the columns from the row data and uses the raw field
        // name as the title, so the localized labels only exist once the schema
        // columns have been applied to the table.
        const autoColumnDefinitions = [
            {field: 'rowIndex', title: 'ID'},
            {field: 'dateCreated', title: 'Date created'},
            {field: 'givenName', title: 'givenName'},
            {field: 'htmlButtons', title: ''},
        ];
        let appliedColumnDefinitions = null;

        host.lang = 'en';
        host.availableTags = [];
        host.form = {
            formId: 'job-offer',
            dataFeedSchema: JSON.stringify({
                properties: {givenName: {localizedName: {de: 'Vorname', en: 'First name'}}},
            }),
        };
        host.submissionTables.draft = {
            identifier: 'submissions-table-draft',
            getColumns: () =>
                autoColumnDefinitions.map((definition) => ({getDefinition: () => definition})),
            setColumns: (columns) => {
                appliedColumnDefinitions = columns;
            },
            getColumnDefinitions: () => appliedColumnDefinitions ?? autoColumnDefinitions,
        };
        host.restoreSubmissionTableState = () => Promise.resolve();

        host.handleTableBuilt(
            new CustomEvent('dbp-tabulator-table-built', {
                detail: {id: 'submissions-table-draft'},
            }),
        );

        assert.deepEqual(host.submissionColumnOptions.draft, [
            {field: 'dateCreated', title: 'Date created'},
            {field: 'givenName', title: 'First name'},
        ]);
    });

    test('should put all submission filters into the routing URL', () => {
        const host = document.createElement('test-form-submissions');
        const searchInput = document.createElement('input');
        const searchColumn = document.createElement('select');
        const searchOperator = document.createElement('select');
        searchColumn.add(new Option('All', 'all'));
        searchColumn.add(new Option('Name', 'name'));
        searchOperator.add(new Option('Like', 'like'));
        searchOperator.add(new Option('Starts', 'starts'));
        searchInput.value = 'Alice';
        searchColumn.value = 'name';
        searchOperator.value = 'starts';

        host.routingUrl = '/job-offer?submitted-search=Existing';
        host.getRoutingData = () => ({
            pathname: '/job-offer',
            queryParams: new URLSearchParams('submitted-search=Existing'),
            hash: '',
        });
        host.getSubmissionsPage = () => ({
            getSearchbar: () => searchInput,
            getSearchSelect: () => searchColumn,
            getSearchOperator: () => searchOperator,
        });
        host.submissionTables.draft = {
            clearFilter: () => {},
            setFilter: () => {},
            getColumnsFields: () => ['name'],
            tabulatorTable: {
                deselectRow: () => {},
                getRows: () => [],
            },
        };
        let routingUrl = '';
        host.addEventListener(ROUTING_URL_CHANGE_EVENT, (event) => {
            routingUrl = event.detail.url;
        });

        host.filterTable('draft');

        const url = new URL(routingUrl, 'https://example.com');
        assert.equal(url.searchParams.get('draft-search'), 'Alice');
        assert.equal(url.searchParams.get('draft-search-column'), 'name');
        assert.equal(url.searchParams.get('draft-search-operator'), 'starts');
        assert.equal(url.searchParams.get('submitted-search'), 'Existing');
    });

    test('should put form and submission pagination into the routing URL', () => {
        const page = document.createElement('test-manage-forms-overview-page');
        page.routingUrl = '/';
        page._urlStateReady = true;
        let routingUrl = '';
        page.addEventListener(ROUTING_URL_CHANGE_EVENT, (event) => {
            routingUrl = event.detail.url;
        });

        page.handleTablePageLoaded({
            detail: {tableId: 'forms-table', page: 3, pageSize: 3, paginationSize: 20},
        });

        const url = new URL(routingUrl, 'https://example.com');
        assert.equal(url.searchParams.get('forms-page'), '3');
        assert.equal(url.searchParams.get('forms-page-size'), '20');

        const host = document.createElement('test-form-submissions');
        host.routingUrl = '/form-1';
        host.addEventListener(ROUTING_URL_CHANGE_EVENT, (event) => {
            routingUrl = event.detail.url;
        });
        host.submissionTables.draft = {
            identifier: 'submissions-table-draft',
            tabulatorTable: {getRows: () => []},
        };
        host._urlStateReadyTables.add('submissions-table-draft');
        host.handleTablePaginationPageLoaded({
            detail: {
                tableId: 'submissions-table-draft',
                page: 2,
                pageSize: 2,
                paginationSize: 10,
            },
        });

        const submissionUrl = new URL(routingUrl, 'https://example.com');
        assert.equal(submissionUrl.pathname, '/form-1');
        assert.equal(submissionUrl.searchParams.get('draft-page'), '2');
        assert.equal(submissionUrl.searchParams.get('draft-page-size'), '10');
    });

    test('should scope pagination size storage to the current user and activity', () => {
        const host = document.createElement('test-manage-forms');
        host.auth = {'user-id': 'user-1'};
        host.isLoggedIn = () => true;

        assert.equal(host.getPaginationSizeStorageKey(), 'formalize-manage-forms-user-1');

        host.auth = {'user-id': 'user-2'};
        assert.equal(host.getPaginationSizeStorageKey(), 'formalize-manage-forms-user-2');

        const submissionsHost = document.createElement('test-manage-submissions');
        submissionsHost.auth = {'user-id': 'user-1'};
        submissionsHost.isLoggedIn = () => true;
        assert.equal(
            submissionsHost.getPaginationSizeStorageKey(),
            'formalize-manage-submissions-user-1',
        );
    });

    test('should put submission details into the activity routing URL', () => {
        const host = document.createElement('test-form-submissions');
        const formId = '11111111-1111-1111-1111-111111111111';
        const submissionId = '22222222-2222-2222-2222-222222222222';
        host.form = {formId};
        host.getRoutingData = () => ({
            pathSegments: [formId],
            queryParams: new URLSearchParams('submitted-page=2'),
            hash: '',
        });
        let routingUrl = '';
        host.addEventListener(ROUTING_URL_CHANGE_EVENT, (event) => {
            routingUrl = event.detail.url;
        });

        host.setSubmissionDetailsRoute(submissionId);
        assert.equal(routingUrl, `/${formId}/details/${submissionId}?submitted-page=2`);

        host.setSubmissionDetailsRoute();
        assert.equal(routingUrl, `/${formId}?submitted-page=2`);
    });

    test('should restore submission filters and pagination from the routing URL', async () => {
        const host = document.createElement('test-form-submissions');
        // restoreSubmissionTableState() waits for the rendered search options, so the
        // host has to be connected for its updateComplete to ever resolve.
        document.body.appendChild(host);
        await host.updateComplete;
        const searchInput = document.createElement('input');
        const searchColumn = document.createElement('select');
        const searchOperator = document.createElement('select');
        searchColumn.add(new Option('All', 'all'));
        searchColumn.add(new Option('Name', 'name'));
        searchOperator.add(new Option('Like', 'like'));
        searchOperator.add(new Option('Starts', 'starts'));
        host.getRoutingData = () => ({
            queryParams: new URLSearchParams(
                'draft-search=Alice&draft-search-column=name&draft-search-operator=starts&draft-page=2&draft-page-size=10',
            ),
        });
        host.getSubmissionsPage = () => ({
            getSearchbar: () => searchInput,
            getSearchSelect: () => searchColumn,
            getSearchOperator: () => searchOperator,
        });
        const calls = [];
        host.submissionTables.draft = {
            identifier: 'submissions-table-draft',
            paginationSize: 5,
            setFilter: (filters) => calls.push(['filter', filters]),
            getColumnsFields: () => ['name'],
            tabulatorTable: {
                deselectRow: () => {},
                getRows: () => [],
                setPageSize: (size) => Promise.resolve(calls.push(['page-size', size])),
                setPage: (page) => Promise.resolve(calls.push(['page', page])),
            },
        };

        await host.restoreSubmissionTableState('draft');

        assert.equal(searchInput.value, 'Alice');
        assert.equal(searchColumn.value, 'name');
        assert.equal(searchOperator.value, 'starts');
        assert.deepInclude(calls, ['page-size', 10]);
        assert.deepInclude(calls, ['page', 2]);
        assert.isTrue(host._urlStateReadyTables.has('submissions-table-draft'));
        host.remove();
    });

    test('should keep the stored page size when the routing URL has no page size', async () => {
        const host = document.createElement('test-form-submissions');
        document.body.appendChild(host);
        await host.updateComplete;
        const searchInput = document.createElement('input');
        const searchColumn = document.createElement('select');
        const searchOperator = document.createElement('select');
        searchColumn.add(new Option('All', 'all'));
        searchOperator.add(new Option('Like', 'like'));
        host.getRoutingData = () => ({queryParams: new URLSearchParams()});
        host.getSubmissionsPage = () => ({
            getSearchbar: () => searchInput,
            getSearchSelect: () => searchColumn,
            getSearchOperator: () => searchOperator,
        });
        const calls = [];
        host.submissionTables.draft = {
            identifier: 'submissions-table-draft',
            paginationSize: 20,
            clearFilter: () => {},
            setFilter: () => {},
            getColumnsFields: () => [],
            tabulatorTable: {
                deselectRow: () => {},
                getRows: () => [],
                setPageSize: (size) => Promise.resolve(calls.push(['page-size', size])),
                setPage: () => Promise.resolve(),
            },
        };

        await host.restoreSubmissionTableState('draft');

        assert.deepInclude(calls, ['page-size', 20]);
        host.remove();
    });

    test('should restore form pagination after table data has loaded', async () => {
        const page = document.createElement('test-manage-forms-overview-page');
        let resolveData;
        const dataLoaded = new Promise((resolve) => {
            resolveData = resolve;
        });
        const calls = [];
        page.forms = [{id: 1}];
        page.showFormsTable = true;
        const table = {
            identifier: 'forms-table',
            tableReady: true,
            tableBuilding: false,
            setData: () => dataLoaded,
        };
        page.getFormsTable = () => table;
        page.restoreTableState = () => {
            calls.push('restore');
        };
        page._urlStateReady = true;

        page.syncTable();
        assert.deepEqual(calls, []);
        assert.isFalse(page._urlStateReady);

        resolveData();
        await dataLoaded;
        await Promise.resolve();

        assert.deepEqual(calls, ['restore']);
    });

    test('should not provide a permission action for submissions', async () => {
        const page = document.createElement('test-manage-form-submissions-page');
        page.noSubmissionAvailable = {draft: false, submitted: true};
        page.isActionAvailable = {draft: false, submitted: false};
        document.body.appendChild(page);
        await page.updateComplete;

        const actions = page.shadowRoot
            .querySelector('#action-dropdown--draft')
            .options.map(({value}) => value);
        assert.notInclude(actions, 'edit-permission');

        page.remove();
    });
});

suite('submission section descriptions', () => {
    test('places translated descriptions below headings, including empty sections', async () => {
        const page = document.createElement('test-manage-form-submissions-page');
        page.showSubmissionTables = true;
        page.enabledStates = {draft: true, submitted: true};
        document.body.appendChild(page);
        try {
            const descriptions = {
                en: [
                    'Drafts are visible only to you and the people you have authorized. A draft is not considered a submitted application and you can still edit it.',
                    'Here you can find submitted applications for which you have read or edit permissions.',
                ],
                de: [
                    'Entwürfe sind nur für Sie und die von Ihnen berechtigten Personen sichtbar. Ein Entwurf gilt nicht als eingereichter Antrag und kann weiterhin bearbeitet werden.',
                    'Hier finden Sie eingereichte Anträge, für die Sie Lese- oder auch Bearbeitungsrechte haben.',
                ],
            };
            for (const lang of ['en', 'de']) {
                page.lang = lang;
                await page.updateComplete;
                const headings = [...page.shadowRoot.querySelectorAll('h3.table-title')];
                assert.lengthOf(headings, 2);
                headings.forEach((heading, index) => {
                    assert.equal(heading.nextElementSibling.tagName, 'P');
                    assert.equal(
                        heading.nextElementSibling.textContent.trim(),
                        descriptions[lang][index],
                    );
                    assert.equal(getComputedStyle(heading.nextElementSibling).display, 'block');
                });
            }

            page.enabledStates = {draft: false, submitted: true};
            await page.updateComplete;
            const paragraphs = page.shadowRoot.querySelectorAll('.submission-table-description');
            assert.isTrue(paragraphs[0].parentElement.classList.contains('hidden'));
            assert.isFalse(paragraphs[1].parentElement.classList.contains('hidden'));
        } finally {
            page.remove();
        }
    });
});

suite('manage-forms and manage-submissions activities', () => {
    test('creation requires form read and collection create permissions, or form or collection management', () => {
        const element = document.createElement('test-manage-submissions');
        for (const [actions, collectionActions, expected] of [
            [[], [], false],
            [['read'], [], false],
            [['create_submissions'], [], false],
            [['update'], [], false],
            [['read', 'create_submissions'], [], false],
            [[], ['create_submissions'], false],
            [['update'], ['create_submissions'], false],
            [['read'], ['read'], false],
            [['read'], ['create_submissions'], true],
            [['manage'], [], true],
            [[], ['manage'], true],
        ]) {
            assert.equal(
                element.canCreateSubmission({
                    grantedFormActions: actions,
                    grantedSubmissionCollectionActions: collectionActions,
                }),
                expected,
                JSON.stringify({actions, collectionActions}),
            );
        }
        assert.isFalse(element.canCreateSubmission(null));
        assert.isTrue(
            element.canCreateSubmission({grantedSubmissionCollectionActions: ['manage']}),
        );
    });

    const aliceIdentifier = 'A7C39E2B5D804F16';
    const bobIdentifier = 'D4B81F6A903CE725';
    const forms = [
        {
            identifier: 'form-own',
            name: 'Own submissions only',
            localizedNames: [],
            grantedActions: ['read', 'create_submissions'],
            grantedFormActions: ['read', 'create_submissions'],
            grantedSubmissionCollectionActions: ['read', 'create_submissions'],
            allowedSubmissionStates: 4,
            dateCreated: '2026-01-01T10:00:00+00:00',
        },
        {
            identifier: 'form-edit',
            name: 'Editable form',
            localizedNames: [],
            grantedActions: ['manage'],
            grantedFormActions: ['manage'],
            grantedSubmissionCollectionActions: ['manage'],
            allowedSubmissionStates: 5,
            dateCreated: '2026-02-01T10:00:00+00:00',
        },
        {
            identifier: 'form-shared',
            name: 'Shared submissions',
            localizedNames: [],
            grantedActions: ['read'],
            grantedFormActions: ['read'],
            grantedSubmissionCollectionActions: [],
            allowedSubmissionStates: 4,
        },
        {
            identifier: 'form-empty',
            name: 'Empty form with broad submission access',
            localizedNames: [],
            grantedActions: ['read'],
            grantedFormActions: ['read'],
            grantedSubmissionCollectionActions: ['read'],
            allowedSubmissionStates: 4,
        },
    ];
    let originalFetch;
    let requests;

    const waitFor = async (predicate, timeout = 5000) => {
        const start = Date.now();
        while (!predicate()) {
            if (Date.now() - start > timeout) throw new Error('Timed out waiting for condition');
            await new Promise((resolve) => setTimeout(resolve, 20));
        }
    };

    const mountActivity = (tagName, route = '/') => {
        const element = document.createElement(tagName);
        element.setAttribute('entry-point-url', 'https://api.example.com');
        element.setAttribute('base-path', '/');
        element.setAttribute('lang', 'en');
        element.routingUrl = route;
        element.routes = [];
        element.sendSetPropertyEvent = (name, value) => {
            if (name === 'routing-url') {
                element.routes.push(value);
                element.routingUrl = value;
            }
        };
        document.body.appendChild(element);
        element.auth = {token: 'token', 'login-status': 'logged-in', 'user-id': aliceIdentifier};
        return element;
    };

    const getOverviewTable = (element) =>
        element.shadowRoot
            ?.querySelector('#overview-page')
            ?.shadowRoot?.querySelector('#tabulator-table-forms');

    setup(() => {
        originalFetch = window.fetch;
        requests = [];
        const json = (data) => Promise.resolve({ok: true, json: () => Promise.resolve(data)});
        window.fetch = (input) => {
            const url = new URL(/** @type {string} */ (input), window.location.origin);
            requests.push(url);
            if (url.pathname === '/modules.json') return json({forms: {}});
            if (url.pathname === '/formalize/forms') return json({'hydra:member': forms});
            if (url.pathname.startsWith('/formalize/forms/')) return json({availableTags: []});
            if (url.pathname.startsWith('/authorization/')) {
                return Promise.resolve({ok: false, status: 404});
            }
            if (url.pathname.startsWith('/base/people/')) {
                const identifier = url.pathname.split('/').at(-1);
                return json({
                    identifier,
                    givenName: identifier === aliceIdentifier ? 'Alice' : 'Bob',
                    familyName: 'Example',
                    localData: {email: `${identifier}@example.com`},
                });
            }
            if (url.pathname === '/formalize/submissions') {
                const formId = url.searchParams.get('formIdentifier');
                return json({
                    'hydra:view':
                        formId === 'form-shared' && !url.searchParams.has('page')
                            ? {
                                  'hydra:next':
                                      '/formalize/submissions?formIdentifier=form-shared&page=2',
                              }
                            : {},
                    'hydra:member': (formId === 'form-empty'
                        ? []
                        : formId === 'form-shared'
                          ? url.searchParams.has('page')
                              ? [1]
                              : [2]
                          : formId === 'form-own'
                            ? [1, 2, 3]
                            : [1, 2]
                    ).map((index) => ({
                        identifier: `${formId}-submission-${index}`,
                        creatorId:
                            formId === 'form-own' && index <= 2 ? aliceIdentifier : bobIdentifier,
                        submissionState: 4,
                        dateCreated: `2026-03-0${index}T10:00:00+00:00`,
                        dataFeedElement: JSON.stringify({firstName: `Alice ${index}`}),
                        tags: [],
                        submittedFiles: [],
                        grantedActions: ['read'],
                    })),
                });
            }
            return json({});
        };
    });

    teardown(() => {
        window.fetch = originalFetch;
        document
            .querySelectorAll('dbp-formalize-manage-forms, dbp-formalize-manage-submissions')
            .forEach((element) => element.remove());
    });

    test('only the submissions overview shows its translated introduction before search', async () => {
        const descriptions = {
            en: 'Here, you can fill out or manage forms based on your permissions. You can only see the forms that you are authorized to access.',
            de: 'Hier können Sie Formulare gemäß Ihren Berechtigungen ausfüllen oder verwalten. Sie sehen nur jene Formulare, für die Sie berechtigt sind.',
        };
        for (const tagName of ['dbp-formalize-manage-forms', 'dbp-formalize-manage-submissions']) {
            const element = mountActivity(tagName);
            await waitFor(() => getOverviewTable(element)?.tabulatorTable?.getData().length > 0);
            for (const lang of ['en', 'de']) {
                element.lang = lang;
                await element.updateComplete;
                const overview = element.shadowRoot.querySelector('#overview-page');
                await overview.updateComplete;
                const description = overview.shadowRoot.querySelector(
                    '.forms-overview-description',
                );
                if (tagName === 'dbp-formalize-manage-forms') {
                    assert.isNull(description);
                } else {
                    assert.equal(description.tagName, 'P');
                    assert.equal(description.textContent.trim(), descriptions[lang]);
                    assert.isTrue(
                        description.nextElementSibling.classList.contains('forms-table-actions'),
                    );
                    assert.ok(description.nextElementSibling.querySelector('#forms-searchbar'));
                    assert.equal(getComputedStyle(description).display, 'block');
                }
            }
            element.remove();
        }
    });

    test('manage-forms only lists editable forms', async () => {
        const element = mountActivity('dbp-formalize-manage-forms');
        await waitFor(() => getOverviewTable(element)?.tabulatorTable?.getData().length > 0);

        const formsRequest = requests.find((url) => url.pathname === '/formalize/forms');
        assert.isNull(formsRequest.searchParams.get('whereMayReadSubmissions'));
        assert.deepEqual(
            element.allForms.map(({formId}) => formId),
            ['form-edit'],
        );
        runRowAction(element.allForms[0].actionButton, 'open-submissions');
        const component = element.getFormSubmissions();
        await waitFor(() => component.rawSubmissions.length === 2);
        await waitFor(
            () =>
                component.showSubmissionTables && component.submissionTables.submitted?.tableReady,
        );
        assert.equal(element.routes.at(-1), '/form-edit');
        assert.lengthOf(component.rawSubmissions, 2);
        assert.isFalse(element.showFormsTable);
    });

    test('direct submission routes load the forms and submission collections only once', async () => {
        const element = mountActivity('dbp-formalize-manage-submissions', '/form-own');
        await waitFor(() => element.getFormSubmissions()?.showSubmissionTables);
        assert.lengthOf(
            requests.filter((url) => url.pathname === '/formalize/forms'),
            1,
        );
        assert.lengthOf(
            requests.filter(
                (url) =>
                    url.pathname === '/formalize/submissions' &&
                    url.searchParams.get('formIdentifier') === 'form-own',
            ),
            1,
        );
    });

    test('refreshing forms during an in-flight submission load does not restart the load', async () => {
        const mockFetch = window.fetch;
        let release;
        let started = false;
        window.fetch = (input, options) => {
            const url = new URL(input, window.location.origin);
            if (
                url.pathname === '/formalize/submissions' &&
                url.searchParams.get('formIdentifier') === 'form-own'
            ) {
                started = true;
                return new Promise((resolve) => {
                    release = () => resolve(mockFetch(input, options));
                });
            }
            return mockFetch(input, options);
        };
        const element = mountActivity('dbp-formalize-manage-submissions', '/form-own');
        await waitFor(() => started);
        await getListOfAllForms(element);
        await element.updateComplete;
        await element.getFormSubmissions().updateComplete;
        release();
        await waitFor(() => element.getFormSubmissions().showSubmissionTables);
        assert.lengthOf(
            requests.filter(
                (url) =>
                    url.pathname === '/formalize/submissions' &&
                    url.searchParams.get('formIdentifier') === 'form-own',
            ),
            1,
        );
        assert.lengthOf(element.getFormSubmissions().rawSubmissions, 3);
    });

    test('manage-submissions lists forms with readable submissions and opens them', async () => {
        const element = mountActivity('dbp-formalize-manage-submissions');
        await waitFor(() => getOverviewTable(element)?.tabulatorTable?.getData().length === 4);

        const formsRequest = requests.find((url) => url.pathname === '/formalize/forms');
        assert.equal(formsRequest.searchParams.get('whereMayReadSubmissions'), 'true');
        assert.deepEqual(
            element.allForms.map(({formId}) => formId),
            ['form-own', 'form-edit', 'form-shared', 'form-empty'],
        );
        assert.isFalse(requests.some((url) => url.pathname.startsWith('/authorization/')));

        // Submissions are only counted for forms with form-level read permission
        await waitFor(() => element.formsSubmissionCounts.size === 3);
        assert.lengthOf(
            requests.filter((url) => url.pathname === '/formalize/forms'),
            1,
        );
        assert.deepEqual(Object.fromEntries(element.formsSubmissionCounts), {
            'form-own': 3,
            'form-edit': 2,
            'form-empty': 0,
        });
        assert.isFalse(
            requests.some(
                (url) =>
                    url.pathname === '/formalize/submissions' &&
                    url.searchParams.get('formIdentifier') === 'form-shared',
            ),
        );
        await waitFor(() =>
            getOverviewTable(element)
                .tabulatorTable.getData()
                .every(({formId, numSubmissions}) =>
                    formId === 'form-shared'
                        ? numSubmissions === null
                        : numSubmissions === element.formsSubmissionCounts.get(formId),
                ),
        );

        // Open the submissions with the row action
        const row = element.allForms.find(({formId}) => formId === 'form-own');
        element.forms.get('form-own').formSlug = 'demo-form';
        runRowAction(row.actionButton, 'open-submissions');
        assert.equal(element.routes.at(-1), '/form-own');

        const formSubmissions = element.shadowRoot.querySelector('dbp-formalize-form-submissions');
        await waitFor(
            () =>
                formSubmissions.submissionTables.submitted?.tabulatorTable?.getData().length === 3,
        );
        assert.equal(formSubmissions.activeFormName, 'Own submissions only');
        assert.lengthOf(
            requests.filter(
                (url) =>
                    url.pathname === '/formalize/submissions' &&
                    url.searchParams.get('formIdentifier') === 'form-own',
            ),
            1,
        );
        assert.equal(
            formSubmissions.submissions.submitted[0].creatorId,
            `Alice Example (${aliceIdentifier}@example.com)`,
        );
        assert.isTrue(
            requests.some(
                (url) =>
                    url.pathname === `/base/people/${aliceIdentifier}` &&
                    url.searchParams.get('includeLocal') === 'email',
            ),
        );
        assert.isFalse(element.showFormsTable);
        assert.isFalse(formSubmissions.hideCreateSubmissionButton);
        await formSubmissions.getSubmissionsPage().updateComplete;
        const createButton = formSubmissions
            .getSubmissionsPage()
            .shadowRoot.querySelector('.table-header.submissions a.button');
        assert.ok(createButton);
        assert.equal(createButton.textContent.trim(), 'Create submission');
        assert.include(createButton.href, '/en/render-form/demo-form?form-identifier=form-own');
        assert.equal(createButton.target, '_blank');

        // The quick view of a submission is always visible next to the row actions menu
        const submissionActions = formSubmissions.submissions.submitted[0].htmlButtons;
        assert.deepEqual(getInlineRowActionIds(submissionActions), ['quick-view']);
        assert.notInclude(getRowActionIds(submissionActions), 'quick-view');
        assert.isTrue(
            requests.some(
                (url) =>
                    url.pathname === '/formalize/submissions' &&
                    url.searchParams.get('formIdentifier') === 'form-own',
            ),
        );

        // Submission search is reflected in the activity routing URL
        const page = formSubmissions.getSubmissionsPage();
        const searchInput = page.getSearchbar('submitted');
        await waitFor(() =>
            formSubmissions._urlStateReadyTables.has('submissions-table-submitted'),
        );
        const table = formSubmissions.submissionTables.submitted.tabulatorTable;
        let filterPasses = 0;
        const countFilterPass = () => filterPasses++;
        table.on('dataFiltering', countFilterPass);
        searchInput.value = 'Alice 1';
        searchInput.dispatchEvent(new Event('input'));
        assert.equal(filterPasses, 0);
        await waitFor(() => element.routes.at(-1) === '/form-own?submitted-search=Alice+1');
        await formSubmissions.updateComplete;
        await new Promise((resolve) => setTimeout(resolve, 50));
        assert.equal(filterPasses, 1);
        table.off('dataFiltering', countFilterPass);
        assert.equal(element.routes.at(-1), '/form-own?submitted-search=Alice+1');

        // Back to the overview keeps only the forms list parameters
        page.shadowRoot.querySelector('.back-navigation button').click();
        await element.updateComplete;
        assert.equal(element.routes.at(-1), '/');
        assert.isTrue(element.showFormsTable);
        assert.equal(element.activeFormId, '');

        // Readable shared submissions are loaded across all API pages.
        element.openFormSubmissions('form-shared');
        await waitFor(() =>
            formSubmissions.rawSubmissions.some(
                (submission) => submission.identifier === 'form-shared-submission-1',
            ),
        );
        assert.lengthOf(formSubmissions.rawSubmissions, 2);
        assert.isTrue(formSubmissions.hideCreateSubmissionButton);
        await formSubmissions.getSubmissionsPage().updateComplete;
        assert.isNull(
            formSubmissions
                .getSubmissionsPage()
                .shadowRoot.querySelector('.table-header.submissions a.button'),
        );
        await waitFor(
            () =>
                formSubmissions.showSubmissionTables &&
                formSubmissions.submissionTables.submitted?.tableReady,
        );

        // Collection-level access qualifies manager-only and empty forms.
        element.routingUrl = '/form-edit';
        await element.updateComplete;
        assert.equal(element.activeFormId, 'form-edit');
        await waitFor(
            () =>
                formSubmissions.activeFormId === 'form-edit' &&
                formSubmissions.showSubmissionTables &&
                formSubmissions.submissionTables.submitted?.tableReady,
        );
        element.routingUrl = '/form-empty';
        await element.updateComplete;
        assert.equal(element.activeFormId, 'form-empty');
        await waitFor(
            () =>
                formSubmissions.activeFormId === 'form-empty' &&
                formSubmissions.showSubmissionTables &&
                !formSubmissions.loadingSubmissionTables,
        );

        // Forms not returned by the backend filter cannot be opened directly.
        element.routingUrl = '/form-excluded';
        await element.updateComplete;
        assert.equal(element.activeFormId, '');
    });
});

suite('shareable links', () => {
    test('website links select the exact form instance and retain personal activity URLs', async () => {
        const links = document.createElement('test-form-links-modal');
        links.lang = 'en';
        document.body.appendChild(links);
        try {
            await links.open({
                formId: 'instance-1',
                formName: 'My form',
                moduleInstance: {getUrlSlug: () => 'demo-form'},
            });
            const inputs = links.shadowRoot.querySelectorAll('input[readonly]');
            assert.lengthOf(inputs, 2);
            assert.equal(
                new URL(inputs[0].value).searchParams.get('form-identifier'),
                'instance-1',
            );
            assert.include(inputs[1].value, '/en/manage-submissions/instance-1');
            const anchors = links.shadowRoot.querySelectorAll('a[target="_blank"]');
            assert.deepEqual(
                [...anchors].map((anchor) => anchor.href),
                [...inputs].map((input) => input.value),
            );
            // Labels and descriptions precede the inputs and are linked to them.
            inputs.forEach((input) => {
                const label = links.shadowRoot.querySelector(`label[for="${input.id}"]`);
                const description = links.shadowRoot.getElementById(
                    input.getAttribute('aria-describedby'),
                );
                assert.ok(label && description);
                assert.isTrue(
                    Boolean(
                        label.compareDocumentPosition(description) &
                        Node.DOCUMENT_POSITION_FOLLOWING,
                    ) &&
                        Boolean(
                            description.compareDocumentPosition(input) &
                            Node.DOCUMENT_POSITION_FOLLOWING,
                        ),
                );
            });
            assert.lengthOf(links.shadowRoot.querySelectorAll('.link-buttons button'), 2);
            links.close();
            const render = document.createElement('dbp-formalize-render-form');
            render.routingUrl = '/demo-form?form-identifier=instance-1';
            render.formUrlSlug = 'demo-form';
            render.formIdentifiers = {'demo-form': 'default-instance'};
            assert.equal(render.getCurrentFormIdentifier(), 'instance-1');
            render.routingUrl = '/demo-form';
            assert.equal(render.getCurrentFormIdentifier(), 'default-instance');
            assert.notInclude(getFormRenderUrl('demo-form', 'en'), 'form-identifier');
        } finally {
            links.remove();
        }
    });
});
