import { useEffect, useState } from "react";


const reminders = (state = [], action) => {

    //  here we should replace all this data by data from backEnd

    const useShareState = () => {

        const [editProfile, setEditProfile] = useState(false);
        const [errorPassEdit, setHandlePassEdit] = useState(false);
        const [hidHomeIntro, sethidHomeIntro] = useState(false);
        const [bottleClassName, setBottleClassName] = useState("")


        // Six types, each with its own paper and hand (see src/typeThemes.js).
        // `option` is the stored value; `label` is what the dropdown shows.
        const MessageOption = [
            { id: 1, option: "secret", label: "Secret" },
            { id: 2, option: "confession", label: "Confession" },
            { id: 3, option: "apology", label: "Apology" },
            { id: 4, option: "motivation", label: "Motivation" },
            { id: 5, option: "diary", label: "Diary" },
            { id: 6, option: "gratitude", label: "Gratitude" },
            { id: 7, option: "thoughts", label: "Thoughts" },
        ]
        const [userInfo, setUserInfo] = useState(() => {
            const saved = (() => {
                try { return JSON.parse(localStorage.getItem("secretsail.user") || "null") } catch { return null }
            })();
            return {
                userName: saved ? saved.userName : "",
                email: saved ? saved.email : "",
                // The chosen mark ("bottle", "wave"…) and the email-notification
                // preference. Both are real account fields on the server; stored
                // here so the profile shows the right thing before a refetch.
                avatar: (saved && saved.avatar) || "",
                notifyEmail: !!(saved && saved.notifyEmail),
                photo: "",
                src: (saved && saved.photo) || "https://cdn.pixabay.com/photo/2015/10/05/22/37/blank-profile-picture-973460_640.png",
                password: "",
                country: (saved && saved.country) || "",
                /* TASK 5E-5 (G-2). The delete-account panel must tell a
                 * password account from a Google-only one: a Google-only row
                 * has no password here, so offering a password box walks the
                 * member into a guaranteed 403. This initialiser rebuilds the
                 * object from an explicit whitelist, so anything not named here
                 * is silently dropped before any component can read it — which
                 * is exactly what happened to these two fields. Booleans only. */
                hasPassword: !!(saved && saved.hasPassword),
                google: !!(saved && saved.google),
            }
        })
        // useEffect(() => {

        //     localStorage.setItem('userInfo', JSON.stringify(userInfo)); //changed

        // }, []);

        // const user = JSON.parse(localStorage.getItem('userInfo')) //changed

        const [editProfileData, seteditProfileData] = useState({
            Password: userInfo.password,
            ConfirmPassword: userInfo.password,
            photo: "",
            src: userInfo.src

        });

        const [sendMessagesBox, setSendMessagesBox] = useState([]);

        const [receivedMessagesBox, setReceivedMessagesBox] = useState([]);

        // Which message types the keepsake-book panel has UNTICKED, kept per
        // box ({ sent: [...], received: [...] }). The panel writes it, the
        // message list reads it, so unticking a row in the panel hides that
        // style from the list on the spot. Empty list = show everything.
        // Kept as "hidden" rather than "shown" so a type this book has never
        // written is never hidden by accident, and kept per box so the ticks on
        // Your Bottles and on Ashore never overwrite each other.
        const [bookFilter, setBookFilter] = useState({ sent: [], received: [] });



        return {
            sendMessagesBox, setSendMessagesBox,
            receivedMessagesBox, setReceivedMessagesBox,
            bookFilter, setBookFilter,
            MessageOption,
            userInfo, setUserInfo,
            editProfile, setEditProfile,
            editProfileData, seteditProfileData,
            errorPassEdit, setHandlePassEdit,
            hidHomeIntro, sethidHomeIntro,
            bottleClassName, setBottleClassName

        }
    }




    const data = {

        useShareState,
    }




    return data;

}

export default reminders