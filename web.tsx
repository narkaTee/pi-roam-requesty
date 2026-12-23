import { defineFacet, Translations } from "@earendil-works/pi-roam/v1";
import { type AttemptId, flowOf } from "@earendil-works/pi-roam/v1/auth";
import {
	ErrorLine,
	type MakeProps,
	NeurologyIcon,
	RowList,
	type ThingSettingsProps,
	thingPage,
	useAction,
	useMakeState,
} from "@earendil-works/pi-roam/v1/web";
import { SignInForm, SignInResume } from "@earendil-works/pi-roam/v1/web/auth";
import { ModelsRefreshedRow, ModelsRow, PromptCacheSettings } from "@earendil-works/pi-roam/v1/web/providers";
import { useState } from "react";
import { messages, Requesty } from "./contract.ts";

const flow = flowOf(Requesty);
function Make({ onState, blocked }: MakeProps<{ attempt: AttemptId }>) {
	const [done, setDone] = useState<AttemptId | undefined>();
	useMakeState(
		onState,
		() =>
			done
				? { kind: "ready", input: { attempt: done } }
				: { kind: "missing", line: "Finish signing in to Requesty first." },
		[done],
	);
	return (
		<div inert={blocked}>
			<SignInResume value="started-here">
				<SignInForm
					flow={flow}
					name="Requesty"
					onDone={setDone}
					onUndone={() => setDone(undefined)}
					press="choices"
				/>
			</SignInResume>
		</div>
	);
}
const READ = ["info", "models", "modelsRefreshedAt", "promptCache"] as const;
function Settings({ thing, held, readOnly }: ThingSettingsProps<typeof Requesty, typeof READ>) {
	const manage = readOnly ? undefined : held.can.manage;
	const refreshing = useAction(manage);
	const signing = useAction(manage);
	const refresh = manage?.refreshModels;
	const signIn = manage?.signInAgain;
	return (
		<div>
			<RowList>
				<ModelsRow models={held.data.models.rows} providerName="Requesty" />
				<ModelsRefreshedRow
					refreshedAt={held.data.modelsRefreshedAt}
					refresh={
						refresh
							? { run: () => void refreshing.run((ctx) => refresh({}, ctx)), pending: refreshing.pending }
							: undefined
					}
				/>
			</RowList>
			<ErrorLine text={refreshing.error} />
			{signIn ? (
				<>
					<SignInForm
						flow={flow}
						name="Requesty"
						label="Sign in again"
						onDone={(attempt) => void signing.run((ctx) => signIn({ attempt }, ctx))}
						press="row"
					/>
					<ErrorLine text={signing.error} />
				</>
			) : null}
			<PromptCacheSettings promptCache={held.data.promptCache} provider={thing} set={manage?.setPromptCache} />
		</div>
	);
}
export default defineFacet((_host, self) => {
	thingPage(self, Requesty, {
		title: messages.message("title"),
		icon: NeurologyIcon,
		views: [],
		configuration: true,
		make: { component: Make },
		settings: { component: Settings, read: READ },
	});
	self.contribute(Translations, messages.translations);
});
